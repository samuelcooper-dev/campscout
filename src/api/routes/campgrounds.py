"""
Campground list and detail endpoints.

GET /campgrounds       — filtered list with pagination
GET /campgrounds/map   — every matching campground in a region, map fields only
GET /campgrounds/availability-window — how far availability data goes
GET /campgrounds/{id}  — single campground detail
"""
import logging
import math
from datetime import date, datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from geoalchemy2 import Geography
from sqlalchemy import cast, func, text
from sqlalchemy.dialects.postgresql import ARRAY as PgARRAY
from sqlalchemy.orm import Session
from sqlalchemy.types import String

from ...models.amenity_flags import AmenityFlag
from ...storage.models import AvailabilitySnapshot, Campground, Campsite
from ..cache import SafeTTLCache
from ..deps import get_db
from ..schemas import (
    AvailabilityWindow,
    CampgroundDetail,
    CampgroundList,
    CampgroundSummary,
    MapItem,
    MapList,
)

log = logging.getLogger(__name__)

METERS_PER_MILE = 1609.344
MAX_RANGE_DAYS = 366

router = APIRouter()

# In-process TTL caches — no Redis needed for v1 single-instance deployment
_list_cache = SafeTTLCache(maxsize=512, ttl=300)   # 5 min
_detail_cache = SafeTTLCache(maxsize=256, ttl=60)  # 60 s
_map_cache = SafeTTLCache(maxsize=128, ttl=300)         # 5 min
_window_cache = SafeTTLCache(maxsize=1, ttl=300)        # 5 min


def _apply_filters(query, has_electricity, has_showers, has_toilets, has_drinking_water,
                   pets_allowed, wildlife_tags, terrain_tags, activity_tags):
    """Amenity and tag filters shared by the list and map endpoints."""
    # Bitwise amenity filters — each flag tested with bitwise AND
    amenity_bit_filters = {
        AmenityFlag.ELECTRICITY:    has_electricity,
        AmenityFlag.SHOWERS:        has_showers,
        AmenityFlag.TOILETS:        has_toilets,
        AmenityFlag.DRINKING_WATER: has_drinking_water,
        AmenityFlag.PETS_ALLOWED:   pets_allowed,
    }
    for flag, val in amenity_bit_filters.items():
        if val is True:
            query = query.filter(
                Campground.amenity_flags.op("&")(int(flag)) != 0
            )
        elif val is False:
            query = query.filter(
                Campground.amenity_flags.op("&")(int(flag)) == 0
            )

    if wildlife_tags:
        tags = [t.strip() for t in wildlife_tags.split(",") if t.strip()]
        if tags:
            query = query.filter(
                Campground.wildlife_tags.op("@>")(cast(tags, PgARRAY(String)))
            )

    if terrain_tags:
        tags = [t.strip() for t in terrain_tags.split(",") if t.strip()]
        if tags:
            query = query.filter(
                Campground.terrain_tags.op("@>")(cast(tags, PgARRAY(String)))
            )

    if activity_tags:
        tags = [t.strip() for t in activity_tags.split(",") if t.strip()]
        if tags:
            query = query.filter(
                Campground.activity_tags.op("@>")(cast(tags, PgARRAY(String)))
            )

    return query


def _apply_proximity(query, place_ids, kind, lat, lon, radius_miles):
    """Keep campgrounds within radius_miles of a named area or a point."""
    meters = radius_miles * METERS_PER_MILE
    here = cast(Campground.location, Geography)
    if place_ids or kind:
        areas = (
            text(
                "EXISTS (SELECT 1 FROM places p WHERE "
                + ("p.id = ANY(:ids)" if place_ids else "p.kind = :kind")
                + " AND ST_DWithin(p.geom::geography, campgrounds.location::geography, :meters))"
            )
        )
        params = {"meters": meters}
        if place_ids:
            params["ids"] = [int(i) for i in place_ids.split(",")]
        else:
            params["kind"] = kind
        query = query.filter(areas.bindparams(**params))
    if lat is not None and lon is not None:
        point = cast(func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326), Geography)
        query = query.filter(func.ST_DWithin(here, point, meters))
    return query


def _apply_dates(db, query, start: date, end: date):
    """Keep campgrounds with at least one site free on every night of the stay."""
    nights = (end - start).days
    if not 0 < nights <= MAX_RANGE_DAYS:
        raise HTTPException(status_code=400, detail=f"Dates must cover 1 to {MAX_RANGE_DAYS} nights")
    free_sites = (
        db.query(AvailabilitySnapshot.campsite_id)
        .filter(
            AvailabilitySnapshot.date >= start,
            AvailabilitySnapshot.date < end,
            AvailabilitySnapshot.status == "Available",
        )
        .group_by(AvailabilitySnapshot.campsite_id)
        .having(func.count() == nights)
    )
    open_campgrounds = db.query(Campsite.campground_id).filter(Campsite.id.in_(free_sites))
    return query.filter(Campground.id.in_(open_campgrounds))


@router.get("", response_model=CampgroundList)
def list_campgrounds(
    response: Response,
    db: Annotated[Session, Depends(get_db)],
    bbox: Annotated[str | None, Query(max_length=100, description="min_lon,min_lat,max_lon,max_lat")] = None,
    state: Annotated[str | None, Query(max_length=2)] = None,
    region: Annotated[str | None, Query(max_length=32)] = None,
    has_electricity: bool | None = None,
    has_showers: bool | None = None,
    has_toilets: bool | None = None,
    has_drinking_water: bool | None = None,
    pets_allowed: bool | None = None,
    wildlife_tags: Annotated[str | None, Query(max_length=300, description="Comma-separated tags; campground must contain ALL")] = None,
    terrain_tags: Annotated[str | None, Query(max_length=300, description="Comma-separated tags; campground must contain ALL")] = None,
    activity_tags: Annotated[str | None, Query(max_length=300, description="Comma-separated activity tags; campground must contain ALL")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    near_place_ids: Annotated[str | None, Query(max_length=200, pattern=r"^\d+(,\d+)*$")] = None,
    near_kind: Annotated[str | None, Query(max_length=32)] = None,
    near_lat: Annotated[float | None, Query(ge=-90, le=90)] = None,
    near_lon: Annotated[float | None, Query(ge=-180, le=180)] = None,
    radius_miles: Annotated[float, Query(gt=0, le=200)] = 25,
    avail_start: date | None = None,
    avail_end: date | None = None,
) -> CampgroundList:
    near = (near_place_ids, near_kind, near_lat, near_lon, radius_miles, avail_start, avail_end)
    cache_key = (*near, bbox, state, region, has_electricity, has_showers, has_toilets,
                 has_drinking_water, pets_allowed, wildlife_tags, terrain_tags,
                 activity_tags, limit, offset)

    cached = _list_cache.get(cache_key)
    if cached is not None:
        response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
        response.headers["X-Cache"] = "HIT"
        return cached

    query = db.query(Campground)

    # Bounding box — matches Leaflet's map.getBounds() format
    if bbox:
        try:
            min_lon, min_lat, max_lon, max_lat = (float(p) for p in bbox.split(","))
        except ValueError:
            raise HTTPException(status_code=400, detail="bbox must be 'min_lon,min_lat,max_lon,max_lat'")
        # float() accepts "nan" and "inf". Reject those. Leaflet can report
        # longitudes past +-180 when zoomed out, so clamp instead of rejecting.
        if not all(math.isfinite(v) for v in (min_lon, min_lat, max_lon, max_lat)):
            raise HTTPException(status_code=400, detail="bbox must be 'min_lon,min_lat,max_lon,max_lat'")
        min_lon, max_lon = (max(-180.0, min(180.0, v)) for v in (min_lon, max_lon))
        min_lat, max_lat = (max(-90.0, min(90.0, v)) for v in (min_lat, max_lat))
        query = query.filter(
            Campground.location.isnot(None),
            func.ST_Within(
                Campground.location,
                func.ST_MakeEnvelope(min_lon, min_lat, max_lon, max_lat, 4326),
            ),
        )

    if state:
        query = query.filter(Campground.state_code == state.upper())

    if region:
        query = query.filter(Campground.region_id == region)

    query = _apply_filters(
        query, has_electricity, has_showers, has_toilets, has_drinking_water,
        pets_allowed, wildlife_tags, terrain_tags, activity_tags,
    )

    query = _apply_proximity(query, near_place_ids, near_kind, near_lat, near_lon, radius_miles)
    if avail_start and avail_end:
        query = _apply_dates(db, query, avail_start, avail_end)

    total = query.count()
    # A fixed order, so pages do not skip or repeat rows.
    items = query.order_by(Campground.id).offset(offset).limit(limit).all()

    result = CampgroundList(
        items=[CampgroundSummary.model_validate(cg) for cg in items],
        total=total,
        limit=limit,
        offset=offset,
    )

    _list_cache[cache_key] = result
    response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
    response.headers["X-Cache"] = "MISS"
    return result


@router.get("/map", response_model=MapList)
def map_campgrounds(
    response: Response,
    db: Annotated[Session, Depends(get_db)],
    region: Annotated[str, Query(max_length=32)],
    has_electricity: bool | None = None,
    has_showers: bool | None = None,
    has_toilets: bool | None = None,
    has_drinking_water: bool | None = None,
    pets_allowed: bool | None = None,
    wildlife_tags: Annotated[str | None, Query(max_length=300)] = None,
    terrain_tags: Annotated[str | None, Query(max_length=300)] = None,
    activity_tags: Annotated[str | None, Query(max_length=300)] = None,
    state: Annotated[str | None, Query(max_length=2)] = None,
    near_place_ids: Annotated[str | None, Query(max_length=200, pattern=r"^\d+(,\d+)*$")] = None,
    near_kind: Annotated[str | None, Query(max_length=32)] = None,
    near_lat: Annotated[float | None, Query(ge=-90, le=90)] = None,
    near_lon: Annotated[float | None, Query(ge=-180, le=180)] = None,
    radius_miles: Annotated[float, Query(gt=0, le=200)] = 25,
    avail_start: date | None = None,
    avail_end: date | None = None,
) -> MapList:
    search = (state, near_place_ids, near_kind, near_lat, near_lon, radius_miles, avail_start, avail_end)
    filters = (has_electricity, has_showers, has_toilets, has_drinking_water,
               pets_allowed, wildlife_tags, terrain_tags, activity_tags)
    response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"

    cached = _map_cache.get((region, *filters, *search))
    if cached is not None:
        response.headers["X-Cache"] = "HIT"
        return cached

    query = db.query(
        Campground.id,
        Campground.name,
        func.ST_Y(Campground.location).label("lat"),
        func.ST_X(Campground.location).label("lon"),
        Campground.terrain_tags,
        Campground.wildlife_tags,
        Campground.state_code,
    ).filter(Campground.region_id == region, Campground.location.isnot(None))
    query = _apply_filters(query, *filters)
    if state:
        query = query.filter(Campground.state_code == state.upper())
    query = _apply_proximity(query, near_place_ids, near_kind, near_lat, near_lon, radius_miles)
    if avail_start and avail_end:
        query = _apply_dates(db, query, avail_start, avail_end)
    rows = query.order_by(Campground.id).all()

    items = [
        MapItem(
            id=r.id, name=r.name, lat=r.lat, lon=r.lon,
            terrain_tags=r.terrain_tags or [], wildlife_tags=r.wildlife_tags or [], state_code=r.state_code,
        )
        for r in rows
    ]
    result = MapList(items=items, total=len(items))
    _map_cache[(region, *filters, *search)] = result
    response.headers["X-Cache"] = "MISS"
    return result


@router.get("/availability-window", response_model=AvailabilityWindow)
def availability_window(
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> AvailabilityWindow:
    result = _window_cache.get("window")
    if result is None:
        last = db.query(func.max(AvailabilitySnapshot.date)).scalar()
        result = AvailabilityWindow(last_date=last)
        _window_cache["window"] = result
    response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
    return result


@router.get("/{campground_id}", response_model=CampgroundDetail)
def get_campground(
    campground_id: int,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> CampgroundDetail:
    cached = _detail_cache.get(campground_id)
    if cached is not None:
        response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=30"
        return cached

    cg = db.query(Campground).filter(Campground.id == campground_id).first()
    if cg is None:
        raise HTTPException(status_code=404, detail="Campground not found")

    result = CampgroundDetail.model_validate(cg)
    _detail_cache[campground_id] = result
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=30"
    return result
