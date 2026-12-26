"""
Availability endpoint.

GET /campgrounds/{id}/availability — campsites free on every night of a stay.

Returns AvailabilityResponse with per-campsite windows so the frontend can show
which specific sites are open and link directly to Recreation.gov.
"""
import logging
from collections import defaultdict
from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

from ...storage.models import AvailabilitySnapshot, Campground, Campsite
from ..cache import SafeTTLCache
from ..deps import get_db
from ..schemas import AvailabilityResponse, CampsiteWindow

log = logging.getLogger(__name__)

router = APIRouter()

# Cache availability queries — 5 min TTL since availability updates hourly
_availability_cache = SafeTTLCache(maxsize=128, ttl=300)

MAX_RANGE_DAYS = 366


@router.get("/{campground_id}/availability", response_model=AvailabilityResponse)
def get_availability(
    campground_id: int,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
    start: Annotated[date, Query(description="Arrival date, ISO format YYYY-MM-DD")],
    end: Annotated[date, Query(description="Departure date (not a night of the stay), YYYY-MM-DD")],
) -> AvailabilityResponse:
    if end <= start:
        raise HTTPException(status_code=400, detail="end must be after start")
    if (end - start).days > MAX_RANGE_DAYS:
        raise HTTPException(status_code=400, detail=f"Date range cannot exceed {MAX_RANGE_DAYS} days")

    cache_key = (campground_id, start, end)
    cached = _availability_cache.get(cache_key)
    if cached is not None:
        response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
        response.headers["X-Cache"] = "HIT"
        return cached

    # Check campground exists and get availability_fetched_at (only fetch needed columns)
    campground = db.query(
        Campground.id, Campground.availability_fetched_at
    ).filter(Campground.id == campground_id).first()
    if not campground:
        raise HTTPException(status_code=404, detail="Campground not found")

    # Fetch only campsite fields needed for the response
    campsites = db.query(
        Campsite.id, Campsite.rec_campsite_id, Campsite.name, Campsite.loop,
        Campsite.site_type, Campsite.reserve_type
    ).filter(Campsite.campground_id == campground_id).all()
    if not campsites:
        return AvailabilityResponse(sites=[], available_site_count=0, fcfs_only=False, no_data=True, start=start, end=end)

    # Campsites exist but availability has never been fetched — still syncing
    if campground.availability_fetched_at is None:
        return AvailabilityResponse(sites=[], available_site_count=0, syncing=True, start=start, end=end)

    campsite_ids = [c.id for c in campsites]

    # Nights of the stay run from arrival up to, not including, departure.
    # (campsite_id, date) is unique, so there is one status per site and night.
    rows = (
        db.query(AvailabilitySnapshot.campsite_id, AvailabilitySnapshot.date)
        .filter(
            AvailabilitySnapshot.campsite_id.in_(campsite_ids),
            AvailabilitySnapshot.date >= start,
            AvailabilitySnapshot.date < end,
            AvailabilitySnapshot.status == "Available",
        )
        .all()
    )
    free_nights: dict[int, list[date]] = defaultdict(list)
    for campsite_id, night in rows:
        free_nights[campsite_id].append(night)

    nights = [start + timedelta(days=n) for n in range((end - start).days)]
    windows = [
        CampsiteWindow(
            rec_campsite_id=c.rec_campsite_id,
            name=c.name,
            loop=c.loop,
            site_type=c.site_type,
            reserve_type=c.reserve_type,
            available_dates=nights,
            total_dates=len(nights),
        )
        for c in campsites
        if len(free_nights.get(c.id, ())) == len(nights)
    ]
    windows.sort(key=lambda w: (w.loop or "", w.name or ""))

    # Last date any of these sites has data for. Nights after it are unknown,
    # not booked.
    synced_through = (
        db.query(func.max(AvailabilitySnapshot.date))
        .filter(AvailabilitySnapshot.campsite_id.in_(campsite_ids))
        .scalar()
    )

    fcfs_only = bool(campsites) and all(c.reserve_type == "first_come" for c in campsites)
    walk_in_only = bool(campsites) and all(
        "walk" in (c.site_type or "").lower() for c in campsites
    )

    result = AvailabilityResponse(
        sites=windows,
        available_site_count=len(windows),
        fcfs_only=fcfs_only,
        walk_in_only=walk_in_only,
        synced_through=synced_through,
        start=start,
        end=end,
    )

    _availability_cache[cache_key] = result
    response.headers["Cache-Control"] = "public, max-age=300, stale-while-revalidate=60"
    response.headers["X-Cache"] = "MISS"
    return result
