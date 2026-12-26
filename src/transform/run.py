"""
Phase 3 transform — reads raw staging tables, populates unified model.

Steps run in order:
  1. campgrounds      — from raw_rec_facilities
  2. nps_link         — enrich campgrounds with NPS data
  3. noaa_bootstrap   — resolve NOAA grid IDs for new campgrounds
  4. campsites        — from raw_rec_campsites
  5. availability     — from raw_rec_availability (upsert, not append)
  6. alerts           — from raw_nps_alerts
  7. weather          — from raw_noaa_forecasts
  8. tags             — extract wildlife/terrain tags
  8.5. prune_stale    — delete past-date availability + weather rows

Every step takes `region` (only touch that region's campgrounds) and `since`
(only read raw rows fetched at or after that time). Both default to None, which
means "everything" — used by the weekly national run and for reprocessing.

Run standalone:
    python -m src.transform.run
    python -m src.transform.run --steps campgrounds campsites   # subset
    python -m src.transform.run --region southeast --since 2026-12-05T00:00:00+00:00
"""
import argparse
import logging
import time
from datetime import date, datetime, timezone
from typing import Iterable

import httpx
from dotenv import load_dotenv
from sqlalchemy import DateTime, bindparam, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from ..ingestion.env import get_env
from ..ingestion.noaa import store_forecast
from ..ingestion.recreation_gov import MONTHS_AHEAD
from ..models.amenity_flags import AmenityFlag, dict_to_flags
from ..storage.database import SessionLocal
from ..storage.models import (
    AvailabilitySnapshot,
    Campground,
    CampgroundAlert,
    Campsite,
    WeatherForecast,
)
from ..storage.raw_models import (
    RawNpsAlerts,
    RawNpsCampground,
    RawNoaaForecast,
    RawRecAvailability,
    RawRecCampsite,
    RawRecFacility,
)
from .entity_resolution import (
    max_vehicle_length,
    normalize_attributes,
    parse_nps_amenities,
    resolve_rec_id_from_nps,
)
from .tag_extractor import extract_tags, strip_html

load_dotenv()
log = logging.getLogger(__name__)

NOAA_BASE = "https://api.weather.gov"

# Region → state mapping (mirrors ingestion/recreation_gov.py)
_REGION_BY_STATE: dict[str, str] = {}
_REGION_STATES = {
    "southeast":   ["FL", "GA", "AL", "MS", "TN", "NC", "SC", "VA", "WV", "KY", "AR"],
    "northeast":   ["ME", "NH", "VT", "MA", "RI", "CT", "NY", "NJ", "PA", "MD", "DE"],
    "great_lakes": ["OH", "IN", "IL", "MI", "WI", "MN", "IA", "MO"],
    "plains":      ["ND", "SD", "NE", "KS", "OK", "TX"],
    "mountain":    ["MT", "ID", "WY", "CO", "NM", "UT", "AZ", "NV"],
    "pacific_west": ["CA", "OR", "WA"],
}
for _rid, _states in _REGION_STATES.items():
    for _s in _states:
        _REGION_BY_STATE[_s] = _rid


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _chunks(items: list, size: int) -> Iterable[list]:
    for i in range(0, len(items), size):
        yield items[i:i + size]


def _raw_query(db: Session, model, since: datetime | None):
    """Raw rows of `model`, oldest first so that later rows win when applied in order."""
    q = db.query(model)
    if since is not None:
        q = q.filter(model.fetched_at >= since)
    return q.order_by(model.fetched_at.asc(), model.id.asc())


def _delete_raw(db: Session, model, ids: Iterable[int]) -> None:
    """Delete raw rows that have been transformed; the raw layer only holds unprocessed data."""
    ids = list(ids)
    for chunk in _chunks(ids, 1000):
        db.query(model).filter(model.id.in_(chunk)).delete(synchronize_session=False)
    db.commit()
    if ids:
        log.info("Deleted %d transformed rows from %s", len(ids), model.__tablename__)


def _region_of_facility(payload: dict) -> str | None:
    addrs = payload.get("FACILITYADDRESS") or []
    state = addrs[0].get("AddressStateCode") if addrs else None
    return _REGION_BY_STATE.get(state.upper()) if state else None


# ---------------------------------------------------------------------------
# Step 1: campgrounds
# ---------------------------------------------------------------------------

def transform_campgrounds(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Populate campgrounds from raw_rec_facilities."""
    rows = _raw_query(db, RawRecFacility, since).all()
    log.info("Processing %d raw facilities (region=%s)", len(rows), region or "all")
    if not rows:
        return

    existing = {cg.rec_facility_id: cg for cg in db.query(Campground).all()}

    # Rows are oldest first; walk newest first and keep the first one seen per facility.
    seen_fids: set[str] = set()
    consumed: list[int] = []
    for row in reversed(rows):
        f = row.payload
        fid = f["FacilityID"]
        if region and _region_of_facility(f) != region:
            continue
        consumed.append(row.id)
        if fid in seen_fids:
            continue
        seen_fids.add(fid)

        cg = existing.get(fid)
        if cg is None:
            cg = Campground(rec_facility_id=fid)
            db.add(cg)
            existing[fid] = cg

        cg.name = f.get("FacilityName", "")
        cg.description = strip_html(f.get("FacilityDescription") or "")
        cg.phone = f.get("FacilityPhone")

        # Extract primary photo URLs from MEDIA array (already fetched via full=true)
        media = f.get("MEDIA", [])
        photos = [m["URL"] for m in media if m.get("MediaType") == "Image" and m.get("URL")]
        cg.photo_urls = photos[:5] if photos else None
        cg.reservation_url = f.get("FacilityReservationURL")
        cg.stay_limit = f.get("StayLimit") or None

        lat = f.get("FacilityLatitude")
        lon = f.get("FacilityLongitude")
        if lat and lon:
            from geoalchemy2.elements import WKTElement
            cg.location = WKTElement(f"POINT({lon} {lat})", srid=4326)

        # State from address
        addrs = f.get("FACILITYADDRESS", [])
        if addrs:
            cg.state_code = addrs[0].get("AddressStateCode")

        # ADA flag — treat as affirmative only when not a clear "no" or empty
        _ada_raw = (f.get("FacilityAdaAccess") or "").strip().lower()
        _ada_no = {"", "n", "no", "none", "undefined"}
        if _ada_raw and _ada_raw not in _ada_no and not _ada_raw.startswith("no "):
            cg.amenity_flags = (cg.amenity_flags or 0) | int(AmenityFlag.ADA_ACCESSIBLE)

        # Assign region from state code
        if cg.state_code:
            cg.region_id = _REGION_BY_STATE.get(cg.state_code.upper())

    db.commit()
    log.info("Campgrounds table: %d rows", db.query(Campground).count())
    _delete_raw(db, RawRecFacility, consumed)


# ---------------------------------------------------------------------------
# Step 2: NPS link
# ---------------------------------------------------------------------------

def transform_nps_link(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Enrich campgrounds with NPS data where we can resolve a match."""
    rows = _raw_query(db, RawNpsCampground, since).all()
    linked = 0

    for row in rows:
        nps = row.payload
        rec_id = resolve_rec_id_from_nps(nps)
        if rec_id is None:
            log.debug("Could not resolve NPS campground '%s' to a rec.gov facility", nps.get("name"))
            continue

        cg = db.query(Campground).filter_by(rec_facility_id=rec_id).one_or_none()
        if cg is None:
            log.debug("NPS linked to rec_id=%s but campground not in DB yet", rec_id)
            continue
        if region and cg.region_id != region:
            continue

        cg.nps_id = nps["id"]
        amenities = parse_nps_amenities(nps)
        existing = cg.amenity_flags or 0
        cg.amenity_flags = dict_to_flags({
            **amenities,
            "has_electricity": bool(existing & int(AmenityFlag.ELECTRICITY)),
            "pets_allowed":    bool(existing & int(AmenityFlag.PETS_ALLOWED)),
            "ada_accessible":  bool(existing & int(AmenityFlag.ADA_ACCESSIBLE)),
        })
        linked += 1

    db.commit()
    log.info("Linked %d NPS campgrounds to facilities", linked)


# ---------------------------------------------------------------------------
# Step 3: NOAA bootstrap
# ---------------------------------------------------------------------------

def _noaa_get(client: httpx.Client, url: str) -> dict:
    wait = 2
    for attempt in range(4):
        resp = client.get(url)
        if resp.status_code in (429, 500, 503):
            log.warning("NOAA %d on attempt %d, backing off %ds", resp.status_code, attempt + 1, wait)
            time.sleep(wait)
            wait *= 2
            continue
        resp.raise_for_status()
        return resp.json()
    raise RuntimeError(f"NOAA still failing: {url}")


def transform_noaa_bootstrap(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """
    For every campground without a noaa_grid_id, call the NOAA Points API
    to resolve its coordinates to a forecast grid, then store the forecast.
    The grid is stored on the campground, so only new campgrounds cost anything.
    """
    sql = (
        "SELECT id, name, ST_Y(location::geometry), ST_X(location::geometry) FROM campgrounds "
        "WHERE noaa_grid_id IS NULL AND location IS NOT NULL"
    )
    params: dict = {}
    if region:
        sql += " AND region_id = :region"
        params["region"] = region
    unbooted = [tuple(row) for row in db.execute(text(sql), params).fetchall()]
    db.commit()  # release the connection before calling NOAA
    log.info("Bootstrapping NOAA for %d campgrounds", len(unbooted))
    if not unbooted:
        return

    def save(cg_id: int, **values) -> None:
        db.query(Campground).filter(Campground.id == cg_id).update(values, synchronize_session=False)
        db.commit()

    ua = get_env("NOAA_USER_AGENT", "campscout")
    with httpx.Client(
        headers={"User-Agent": ua, "Accept": "application/geo+json"},
        timeout=15,
        follow_redirects=True,
    ) as client:
        for cg_id, name, lat, lon in unbooted:
            try:
                points = _noaa_get(client, f"{NOAA_BASE}/points/{lat:.4f},{lon:.4f}")
            except Exception as exc:
                log.warning("NOAA Points failed campground=%s: %s — marking stale", name, exc)
                save(cg_id, weather_stale=True)
                time.sleep(1)
                continue

            props = points["properties"]
            grid_id = f"{props['gridId']}/{props['gridX']}/{props['gridY']}"
            values = {"noaa_grid_id": grid_id, "noaa_forecast_url": props["forecast"], "weather_stale": False}

            # Fetch and store the forecast in the raw table (one row per grid)
            try:
                forecast = _noaa_get(client, props["forecast"])
                store_forecast(db, grid_id, forecast["properties"])
                values["weather_fetched_at"] = datetime.now(timezone.utc)
            except Exception as exc:
                log.warning("Forecast fetch failed grid=%s: %s — marking stale", grid_id, exc)
                values["weather_stale"] = True

            save(cg_id, **values)
            log.info("Bootstrapped NOAA for campground=%s grid=%s", name, grid_id)
            time.sleep(1)


# ---------------------------------------------------------------------------
# Step 4: campsites
# ---------------------------------------------------------------------------

_RESERVE_TYPES = {
    "Site-Specific":          "site_specific",
    "First Come First Serve": "first_come",
    "Lottery":                "lottery",
    "Pass":                   "pass",
}


def transform_campsites(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Populate campsites from raw_rec_campsites."""
    rows = _raw_query(db, RawRecCampsite, since).all()
    log.info("Processing %d raw campsite payloads (region=%s)", len(rows), region or "all")
    if not rows:
        return

    cg_by_fid = {
        fid: (cid, rid)
        for fid, cid, rid in db.query(Campground.rec_facility_id, Campground.id, Campground.region_id).all()
    }

    # Newest payload per facility wins. Rows we process (or can safely discard) are
    # deleted at the end; rows of other regions are left for their own run.
    latest: dict[str, RawRecCampsite] = {}
    consumed: list[int] = []
    for row in rows:
        latest[row.facility_id] = row
        found = cg_by_fid.get(row.facility_id)
        if (found is None and region is None) or (found is not None and (not region or found[1] == region)):
            consumed.append(row.id)

    touched: set[int] = set()
    for facility_id, row in latest.items():
        found = cg_by_fid.get(facility_id)
        if found is None:
            log.warning("No campground for facility_id=%s — skipping campsites", facility_id)
            continue
        cg_id, cg_region = found
        if region and cg_region != region:
            continue

        existing = {
            cs.rec_campsite_id: cs
            for cs in db.query(Campsite).filter(Campsite.campground_id == cg_id).all()
        }
        for site in row.payload:
            site_id = site["CampsiteID"]
            cs = existing.get(site_id)
            if cs is None:
                cs = db.query(Campsite).filter_by(rec_campsite_id=site_id).one_or_none()
            if cs is None:
                cs = Campsite(rec_campsite_id=site_id, campground_id=cg_id)
                db.add(cs)

            cs.name = site.get("CampsiteName")
            cs.loop = site.get("Loop")
            cs.site_type = site.get("CampsiteType")
            cs.type_of_use = site.get("TypeOfUse")
            cs.is_reservable = site.get("CampsiteReservable", False)

            raw_rt = (site.get("CampsiteReserveType") or "").strip()
            cs.reserve_type = _RESERVE_TYPES.get(raw_rt) or ("site_specific" if cs.is_reservable else "first_come")
            cs.ada_accessible = site.get("CampsiteAccessible", False)
            cs.max_vehicle_length_ft = max_vehicle_length(site.get("PERMITTEDEQUIPMENT", []))

            attrs = normalize_attributes(site.get("ATTRIBUTES", []))
            cs.has_electricity = attrs["has_electricity"] or "electric" in (cs.site_type or "").lower()
            cs.has_water_hookup = attrs["has_water_hookup"]
            cs.has_sewer_hookup = attrs["has_sewer_hookup"]
            cs.pets_allowed = attrs["pets_allowed"]
            cs.max_occupants = attrs["max_occupants"]

        db.commit()
        touched.add(cg_id)

    # Roll up electricity and pets from campsites to campground amenity_flags (set-based)
    elec, pets = int(AmenityFlag.ELECTRICITY), int(AmenityFlag.PETS_ALLOWED)
    for chunk in _chunks(sorted(touched), 500):
        db.execute(
            text(
                "UPDATE campgrounds c SET amenity_flags = "
                "  (COALESCE(c.amenity_flags, 0) & ~CAST(:elec AS integer) & ~CAST(:pets AS integer)) "
                "  | CASE WHEN EXISTS (SELECT 1 FROM campsites s WHERE s.campground_id = c.id "
                "                      AND s.has_electricity) THEN CAST(:elec AS integer) ELSE 0 END "
                "  | CASE WHEN EXISTS (SELECT 1 FROM campsites s WHERE s.campground_id = c.id "
                "                      AND s.pets_allowed) THEN CAST(:pets AS integer) ELSE 0 END "
                "WHERE c.id = ANY(:ids)"
            ),
            {"elec": elec, "pets": pets, "ids": chunk},
        )
    db.commit()
    log.info("Campsites table: %d rows", db.query(Campsite).count())
    _delete_raw(db, RawRecCampsite, consumed)


# ---------------------------------------------------------------------------
# Step 5: availability (upsert model)
# ---------------------------------------------------------------------------

def _offered(payload: dict, site_ids: dict[str, int], first: date, last: date) -> dict[tuple, str]:
    """{(campsite id, date): status} for the bookable dates of `payload` within [first, last)."""
    offered: dict[tuple, str] = {}
    for rec_site_id, site_data in payload.get("campsites", {}).items():
        site_id = site_ids.get(rec_site_id)
        if site_id is None or site_data.get("type_of_use") == "Day":
            continue
        for dt_str, status in site_data.get("availabilities", {}).items():
            # "Not Reservable" dates are not stored; a row that turns into one is deleted.
            if status == "Not Reservable":
                continue
            try:
                day = date.fromisoformat(dt_str[:10])
            except ValueError:
                continue
            if first <= day < last:
                offered[(site_id, day)] = status
    return offered


def apply_facility_availability(db: Session, facility_id: str, since: datetime | None = None) -> int:
    """
    Apply one facility's raw availability rows in a single transaction.

    For each fetched month only changed rows are written, and dates that are no
    longer offered are deleted. Months that were not fetched are left alone, and
    the campground is marked fresh only when every month was fetched.
    Returns the number of rows inserted, updated or deleted.
    """
    cg_id = db.query(Campground.id).filter(Campground.rec_facility_id == facility_id).scalar()
    if cg_id is None:
        return 0
    q = db.query(RawRecAvailability).filter(RawRecAvailability.facility_id == facility_id)
    if since is not None:
        q = q.filter(RawRecAvailability.fetched_at >= since)
    raws = q.order_by(RawRecAvailability.fetched_at.asc(), RawRecAvailability.id.asc()).all()
    if not raws:
        return 0

    latest = {raw.month: raw for raw in raws}  # oldest first, so the newest wins
    site_ids = dict(
        db.query(Campsite.rec_campsite_id, Campsite.id).filter(Campsite.campground_id == cg_id).all()
    )
    today = date.today()
    changes = 0

    for month, raw in sorted(latest.items()):
        first = max(month, today)
        last = date(month.year + month.month // 12, month.month % 12 + 1, 1)
        offered = _offered(raw.payload, site_ids, first, last)
        existing = {
            (row.campsite_id, row.date): (row.id, row.status)
            for row in db.query(
                AvailabilitySnapshot.id, AvailabilitySnapshot.campsite_id,
                AvailabilitySnapshot.date, AvailabilitySnapshot.status,
            ).filter(
                AvailabilitySnapshot.campsite_id.in_(list(site_ids.values())),
                AvailabilitySnapshot.date >= first,
                AvailabilitySnapshot.date < last,
            )
        }

        upserts = [
            {"campsite_id": key[0], "date": key[1], "status": status, "fetched_at": raw.fetched_at}
            for key, status in offered.items()
            if key not in existing or existing[key][1] != status
        ]
        gone = [row_id for key, (row_id, _) in existing.items() if key not in offered]

        for chunk in _chunks(upserts, 1000):
            stmt = pg_insert(AvailabilitySnapshot)
            db.execute(
                stmt.on_conflict_do_update(
                    index_elements=["campsite_id", "date"],
                    set_={"status": stmt.excluded.status, "fetched_at": stmt.excluded.fetched_at},
                ),
                chunk,
            )
        for chunk in _chunks(gone, 1000):
            db.query(AvailabilitySnapshot).filter(AvailabilitySnapshot.id.in_(chunk)).delete(
                synchronize_session=False
            )
        changes += len(upserts) + len(gone)

    if len(latest) >= MONTHS_AHEAD:
        db.execute(
            text("UPDATE campgrounds SET availability_fetched_at = :t WHERE id = :id").bindparams(
                bindparam("t", type_=DateTime(timezone=True))
            ),
            {"t": max(raw.fetched_at for raw in latest.values()), "id": cg_id},
        )
    db.query(RawRecAvailability).filter(RawRecAvailability.id.in_([r.id for r in raws])).delete(
        synchronize_session=False
    )
    db.commit()
    return changes


def transform_availability(
    db: Session,
    region: str | None = None,
    since: datetime | None = None,
    regions: list[str] | None = None,
) -> None:
    """
    Apply every unprocessed raw_rec_availability row, one facility at a time.
    The availability job applies each facility as it is fetched; this step is for
    reprocessing and for rows left behind by a run that stopped part way.

    Only processes campgrounds in the selected regions (`region`, else `regions`,
    else Southeast only), to keep availability_snapshots within Neon's limit.
    """
    if region:
        regions = [region]
    elif regions is None:
        regions = ["southeast"]

    in_regions = db.query(Campground.rec_facility_id).filter(Campground.region_id.in_(regions))
    q = db.query(RawRecAvailability.facility_id).filter(
        RawRecAvailability.facility_id.in_(in_regions.scalar_subquery())
    )
    if since is not None:
        q = q.filter(RawRecAvailability.fetched_at >= since)
    facility_ids = [r[0] for r in q.distinct().all()]
    log.info("Processing raw availability for %d facilities (regions: %s)", len(facility_ids), regions)

    changes = sum(apply_facility_availability(db, fid, since=since) for fid in facility_ids)
    log.info("Availability snapshots: %d rows changed", changes)


# ---------------------------------------------------------------------------
# Step 6: alerts
# ---------------------------------------------------------------------------

def alert_upsert(values: dict):
    """Insert an alert, or overwrite the stored copy with what NPS returns now."""
    stmt = pg_insert(CampgroundAlert).values(**values)
    return stmt.on_conflict_do_update(
        index_elements=["campground_id", "nps_alert_id"],
        set_={c: getattr(stmt.excluded, c) for c in (
            "title", "description", "category", "published_at", "fetched_at",
        )},
    )


def transform_alerts(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Populate campground_alerts from raw_nps_alerts."""
    raw_rows = _raw_query(db, RawNpsAlerts, since).all()
    log.info("Processing %d raw alert payloads", len(raw_rows))
    if not raw_rows:
        return
    inserted = 0
    removed = 0

    nps_ids_by_park: dict[str, list[str]] = {}
    for nps_id, payload in db.query(RawNpsCampground.nps_id, RawNpsCampground.payload).all():
        nps_ids_by_park.setdefault(payload.get("parkCode", ""), []).append(nps_id)
    cg_by_nps = {
        nps_id: (cid, rid)
        for nps_id, cid, rid in db.query(Campground.nps_id, Campground.id, Campground.region_id)
        .filter(Campground.nps_id.isnot(None)).all()
    }

    # The newest payload per park is the park's current alert list.
    latest_by_park: dict[str, RawNpsAlerts] = {}
    for raw in raw_rows:
        latest_by_park[raw.park_code] = raw

    for raw in latest_by_park.values():
        # Alerts NPS no longer returns for this park are dropped from the served table.
        current_ids = {a["id"] for a in raw.payload if a.get("id")}
        park_cg_ids = {
            cg_by_nps[n][0]
            for n in nps_ids_by_park.get(raw.park_code, [])
            if n in cg_by_nps and (not region or cg_by_nps[n][1] == region)
        }
        if park_cg_ids:
            removed += db.query(CampgroundAlert).filter(
                CampgroundAlert.campground_id.in_(park_cg_ids),
                CampgroundAlert.nps_alert_id.notin_(current_ids),
            ).delete(synchronize_session=False)

        for alert in raw.payload:
            for nps_id in nps_ids_by_park.get(alert.get("parkCode", ""), []):
                found = cg_by_nps.get(nps_id)
                if found is None:
                    continue
                cg_id, cg_region = found
                if region and cg_region != region:
                    continue

                published = None
                li = alert.get("lastIndexedDate", "")
                if li:
                    try:
                        published = datetime.fromisoformat(li.split(".")[0])
                    except ValueError:
                        pass

                stmt = alert_upsert({
                    "campground_id": cg_id,
                    "nps_alert_id": alert["id"],
                    "title": alert.get("title", ""),
                    "description": alert.get("description"),
                    "category": alert.get("category"),
                    "affects_whole_campground": True,
                    "published_at": published,
                    "fetched_at": raw.fetched_at,
                })
                db.execute(stmt)
                inserted += 1

    db.commit()
    log.info("Campground alerts: %d upserted, %d no longer current removed", inserted, removed)
    _delete_raw(db, RawNpsAlerts, [r.id for r in raw_rows])


# ---------------------------------------------------------------------------
# Step 7: weather
# ---------------------------------------------------------------------------

def build_weather_rows(raw_rows, cgs_by_grid: dict[str, list[int]]) -> list[dict]:
    """
    Turn raw forecast payloads into weather_forecasts rows, one per
    (campground, date, day/night). Later raw rows overwrite earlier ones.
    """
    rows: dict[tuple, dict] = {}
    for raw in raw_rows:
        for period in raw.payload.get("periods", []):
            try:
                forecast_date = date.fromisoformat(period["startTime"][:10])
            except (KeyError, ValueError):
                continue
            precip_val = (period.get("probabilityOfPrecipitation") or {}).get("value")
            is_day = period.get("isDaytime", True)
            for cg_id in cgs_by_grid.get(raw.grid_id, []):
                rows[(cg_id, forecast_date, is_day)] = {
                    "campground_id": cg_id,
                    "forecast_date": forecast_date,
                    "is_daytime": is_day,
                    "temperature_f": period.get("temperature"),
                    "precip_pct": int(precip_val) if precip_val is not None else None,
                    "wind_speed": period.get("windSpeed"),
                    "wind_direction": period.get("windDirection"),
                    "short_forecast": period.get("shortForecast"),
                    "detailed_forecast": period.get("detailedForecast"),
                    "fetched_at": raw.fetched_at,
                }
    return list(rows.values())


def transform_weather(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Populate weather_forecasts from raw_noaa_forecasts."""
    q = db.query(Campground.noaa_grid_id, Campground.id).filter(Campground.noaa_grid_id.isnot(None))
    if region:
        q = q.filter(Campground.region_id == region)
    cgs_by_grid: dict[str, list[int]] = {}
    for grid_id, cg_id in q.all():
        cgs_by_grid.setdefault(grid_id, []).append(cg_id)

    raw_rows = (
        _raw_query(db, RawNoaaForecast, since)
        .filter(RawNoaaForecast.grid_id.in_(list(cgs_by_grid)))
        .all()
    )
    log.info("Processing %d raw forecast payloads", len(raw_rows))

    values = build_weather_rows(raw_rows, cgs_by_grid)
    for chunk in _chunks(values, 1000):
        stmt = pg_insert(WeatherForecast)
        db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_weather_campground_date_tod",
                set_={c: getattr(stmt.excluded, c) for c in (
                    "temperature_f", "precip_pct", "wind_speed", "wind_direction",
                    "short_forecast", "detailed_forecast", "fetched_at",
                )},
            ),
            chunk,
        )
    db.commit()
    log.info("Weather forecasts: %d upserted", len(values))
    _delete_raw(db, RawNoaaForecast, [r.id for r in raw_rows])


# ---------------------------------------------------------------------------
# Step 8: tag extraction
# ---------------------------------------------------------------------------

def transform_tags(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """Extract wildlife and terrain tags from campground text fields."""
    q = db.query(Campground)
    if region:
        q = q.filter(Campground.region_id == region)
    campgrounds = q.all()
    log.info("Extracting tags for %d campgrounds", len(campgrounds))

    nps_ids = {cg.nps_id for cg in campgrounds if cg.nps_id}
    nps_payloads: dict[str, dict] = {}
    if nps_ids:
        for nps_id, payload in (
            db.query(RawNpsCampground.nps_id, RawNpsCampground.payload)
            .filter(RawNpsCampground.nps_id.in_(list(nps_ids)))
            .order_by(RawNpsCampground.fetched_at.asc())
            .all()
        ):
            nps_payloads[nps_id] = payload

    alert_text: dict[int, list[str]] = {}
    for cg_id, desc in db.query(CampgroundAlert.campground_id, CampgroundAlert.description).all():
        alert_text.setdefault(cg_id, []).append(desc or "")

    for cg in campgrounds:
        # Gather text: facility description + any NPS fields we have via raw table
        text_parts = [cg.description or ""]
        nps = nps_payloads.get(cg.nps_id) if cg.nps_id else None
        if nps:
            text_parts += [
                nps.get("description", ""),
                nps.get("weatherOverview", ""),
                nps.get("regulationsOverview", ""),
            ]
        text_parts += alert_text.get(cg.id, [])

        wildlife, landscape, activities = extract_tags(" ".join(text_parts))
        cg.wildlife_tags = wildlife or None
        cg.terrain_tags = landscape or None
        cg.activity_tags = activities or None

    db.commit()
    log.info("Tags extracted")


# ---------------------------------------------------------------------------
# Step 8.5: prune stale data
# ---------------------------------------------------------------------------

def prune_stale_data(db: Session, region: str | None = None, since: datetime | None = None) -> None:
    """
    Delete past-date availability and weather rows, the only served tables keyed by
    date. Always global (past dates are never wanted, whatever the region), and run
    on every daily sync. Alerts NPS stopped returning are removed in transform_alerts;
    raw rows are deleted by the step that transforms them.
    """
    avail_deleted = db.execute(
        text("DELETE FROM availability_snapshots WHERE date < CURRENT_DATE")
    ).rowcount
    weather_deleted = db.execute(
        text("DELETE FROM weather_forecasts WHERE forecast_date < CURRENT_DATE")
    ).rowcount
    db.commit()
    log.info("Pruned %d past availability rows, %d past weather rows", avail_deleted, weather_deleted)


# ---------------------------------------------------------------------------
# Orchestrator
# ---------------------------------------------------------------------------

ALL_STEPS = ["campgrounds", "nps_link", "noaa_bootstrap", "campsites",
             "availability", "alerts", "weather", "tags", "prune_stale"]

_STEP_FNS = {
    "campgrounds":   transform_campgrounds,
    "nps_link":      transform_nps_link,
    "noaa_bootstrap": transform_noaa_bootstrap,
    "campsites":     transform_campsites,
    "availability":  transform_availability,
    "alerts":        transform_alerts,
    "weather":       transform_weather,
    "tags":          transform_tags,
    "prune_stale":   prune_stale_data,
}


def run(steps: list[str] = ALL_STEPS, region: str | None = None, since: datetime | None = None) -> None:
    with SessionLocal() as db:
        for step in steps:
            log.info("=== Step: %s ===", step)
            _STEP_FNS[step](db, region=region, since=since)
    log.info("Transform complete")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Run the CampScout transform pipeline.")
    parser.add_argument("--steps", nargs="+", choices=ALL_STEPS, default=ALL_STEPS,
                        metavar="STEP", help=f"Steps to run (default: all). Choices: {ALL_STEPS}")
    parser.add_argument("--region", default=None, help="Only transform this region")
    parser.add_argument("--since", default=None, help="Only read raw rows fetched at/after this ISO time")
    args = parser.parse_args()
    run(steps=args.steps, region=args.region,
        since=datetime.fromisoformat(args.since) if args.since else None)
