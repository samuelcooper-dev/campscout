"""
Recreation.gov ingestion — facilities (campgrounds) and campsites.

Writes raw API responses to raw_rec_facilities, raw_rec_campsites, and
raw_rec_availability staging tables.

Run standalone:
    python -m src.ingestion.recreation_gov
    python -m src.ingestion.recreation_gov --regions southeast --limit 5
    python -m src.ingestion.recreation_gov --states GA NC --limit 5
"""
import argparse
import logging
import os
import time
from datetime import date, datetime, timezone

import httpx
from dotenv import load_dotenv

from .env import get_env
from .throttle import RateLimiter, get_json
from ..storage.database import SessionLocal
from ..storage.raw_models import RawRecAvailability, RawRecCampsite, RawRecFacility

load_dotenv()

log = logging.getLogger(__name__)

RIDB_URL = "https://ridb.recreation.gov/api/v1"
AVAIL_URL = "https://www.recreation.gov/api/camps/availability/campground"

# Region → state mapping (canonical; shared with nps.py and transform)
REGION_STATES: dict[str, list[str]] = {
    "southeast":   ["FL", "GA", "AL", "MS", "TN", "NC", "SC", "VA", "WV", "KY", "AR"],
    "northeast":   ["ME", "NH", "VT", "MA", "RI", "CT", "NY", "NJ", "PA", "MD", "DE"],
    "great_lakes": ["OH", "IN", "IL", "MI", "WI", "MN", "IA", "MO"],
    "plains":      ["ND", "SD", "NE", "KS", "OK", "TX"],
    "mountain":    ["MT", "ID", "WY", "CO", "NM", "UT", "AZ", "NV"],
    "pacific_west": ["CA", "OR", "WA"],
}

# Default target: Southeast only (original scope)
DEFAULT_REGIONS = ["southeast"]

PAGE_SIZE = 50
MONTHS_AHEAD = 3  # rolling 90-day window
AVAILABILITY_MIN_AGE_HOURS = 12
# More than the default, so a campground can sit out a longer rate-limit block.
AVAILABILITY_ATTEMPTS = 8


def _requests_per_second() -> float:
    try:
        rate = float(os.environ.get("RECGOV_REQUESTS_PER_SECOND", "").strip())
    except ValueError:
        return 2.0
    return rate if rate > 0 else 2.0


# One limiter for every worker and both recreation.gov APIs.
limiter = RateLimiter(min_interval=1 / _requests_per_second())


def _month_start(year: int, month: int) -> date:
    """Return date(year, month, 1) with month overflow handling."""
    year += (month - 1) // 12
    month = (month - 1) % 12 + 1
    return date(year, month, 1)


def _get(client: httpx.Client, url: str, **kwargs) -> dict:
    """GET paced by the shared limiter; a 429 pauses every worker."""
    return get_json(client, url, limiter, **kwargs)


def ingest_facilities(
    client: httpx.Client, db, states: list[str], limit: int | None
) -> tuple[list[str], list[str]]:
    """
    Fetch all campground facilities for the given states.
    Writes each facility to raw_rec_facilities.
    Returns (facility IDs ingested, states that failed). One state failing does not stop the rest.

    The session is committed before each request, so no connection is held during HTTP calls.
    """
    facility_ids: list[str] = []
    failed_states: list[str] = []

    for state in states:
        log.info("Fetching facilities state=%s", state)
        offset = 0
        try:
            while True:
                data = _get(
                    client,
                    f"{RIDB_URL}/facilities",
                    params={
                        "state": state,
                        "activity": "9",  # CAMPING activity ID in RIDB
                        "limit": PAGE_SIZE,
                        "offset": offset,
                        "full": "true",
                    },
                )
                records = data.get("RECDATA", [])
                if not records:
                    break

                # One raw row per facility: drop the old rows for this page in the same transaction.
                db.query(RawRecFacility).filter(
                    RawRecFacility.facility_id.in_([r["FacilityID"] for r in records])
                ).delete(synchronize_session=False)

                for rec in records:
                    db.add(RawRecFacility(facility_id=rec["FacilityID"], payload=rec))
                    facility_ids.append(rec["FacilityID"])
                    if limit and len(facility_ids) >= limit:
                        db.commit()
                        log.info("Reached limit=%d, stopping facility fetch", limit)
                        return facility_ids, failed_states

                db.commit()

                total = int(data.get("METADATA", {}).get("RESULTS", {}).get("TOTAL_COUNT", 0))
                offset += PAGE_SIZE
                if offset >= total:
                    break
        except Exception as exc:
            db.rollback()
            failed_states.append(state)
            log.error("Facility fetch failed state=%s: %s", state, exc)

    return facility_ids, failed_states


def ingest_campsites(client: httpx.Client, db, facility_id: str) -> None:
    """
    Fetch all campsites for a facility.
    Writes one row to raw_rec_campsites with the full list as payload.
    """
    log.debug("Fetching campsites facility=%s", facility_id)
    offset = 0
    all_sites: list[dict] = []

    while True:
        data = _get(
            client,
            f"{RIDB_URL}/facilities/{facility_id}/campsites",
            params={"limit": PAGE_SIZE, "offset": offset},
        )
        records = data.get("RECDATA", [])
        if not records:
            break
        all_sites.extend(records)

        total = int(data.get("METADATA", {}).get("RESULTS", {}).get("TOTAL_COUNT", 0))
        offset += PAGE_SIZE
        if offset >= total:
            break

    if all_sites:
        # One raw row per facility: replace the old one in the same transaction.
        db.query(RawRecCampsite).filter_by(facility_id=facility_id).delete(synchronize_session=False)
        db.add(RawRecCampsite(facility_id=facility_id, payload=all_sites))
        db.commit()
        log.debug("Stored %d campsites facility=%s", len(all_sites), facility_id)
    else:
        log.debug("No campsites found facility=%s", facility_id)


def ingest_availability(
    client: httpx.Client,
    facility_id: str,
    months_ahead: int = MONTHS_AHEAD,
    session_factory=None,
) -> list[date]:
    """
    Fetch availability for the next N months and store one raw row per month fetched.
    Returns the months that failed (empty when everything was fetched).

    Uses the unofficial recreation.gov availability endpoint (not RIDB).
    Skips if the campground was fetched within the last 12 hours.

    No database connection is held while requests are in flight. The campground is
    not marked fresh here: the transform does that, and only for a complete fetch.
    """
    from ..storage.models import Campground

    session_factory = session_factory or SessionLocal
    with session_factory() as db:
        fetched_at = (
            db.query(Campground.availability_fetched_at)
            .filter(Campground.rec_facility_id == facility_id)
            .scalar()
        )
    if fetched_at is not None:
        if fetched_at.tzinfo is None:
            fetched_at = fetched_at.replace(tzinfo=timezone.utc)
        age_hours = (datetime.now(timezone.utc) - fetched_at).total_seconds() / 3600
        if age_hours < AVAILABILITY_MIN_AGE_HOURS:
            log.info("Skipping availability facility=%s (fetched %.1fh ago)", facility_id, age_hours)
            return []

    today = date.today()
    base = _month_start(today.year, today.month)
    months = [_month_start(base.year, base.month + i) for i in range(months_ahead)]

    payloads: dict[date, dict] = {}
    failed: list[date] = []
    for i, month in enumerate(months):
        log.debug("Fetching availability facility=%s month=%s", facility_id, month)
        try:
            data = _get(
                client,
                f"{AVAIL_URL}/{facility_id}/month",
                attempts=AVAILABILITY_ATTEMPTS,
                params={"start_date": f"{month.isoformat()}T00:00:00.000Z"},
            )
            if not isinstance(data.get("campsites"), dict):
                raise ValueError("response has no campsites object")
            payloads[month] = data
        except httpx.HTTPStatusError as exc:
            # 404 = facility has no availability (day-use only, etc.). Record the
            # remaining months as offering nothing, so it leaves the front of the queue.
            if exc.response.status_code == 404:
                log.info("No availability for facility=%s (404)", facility_id)
                payloads.update({m: {"campsites": {}} for m in months[i:]})
                break
            log.warning("Availability fetch failed facility=%s month=%s: %s", facility_id, month, exc)
            failed.append(month)
        except Exception as exc:  # noqa: BLE001
            log.warning("Availability fetch failed facility=%s month=%s: %s", facility_id, month, exc)
            failed.append(month)

    if payloads:
        # Replace this facility's raw rows in one transaction.
        with session_factory() as db:
            db.query(RawRecAvailability).filter_by(facility_id=facility_id).delete(
                synchronize_session=False
            )
            for month, payload in payloads.items():
                db.add(RawRecAvailability(facility_id=facility_id, month=month, payload=payload))
            db.commit()

    return failed


def run(
    regions: list[str] = DEFAULT_REGIONS,
    states: list[str] | None = None,
    limit: int | None = None,
    availability_only: bool = False,
) -> None:
    """
    Run the Recreation.gov ingestion for the specified regions (or explicit states).

    Args:
        regions: list of region slugs (e.g. ["southeast", "northeast"])
        states: explicit state list — overrides regions if provided
        limit: max facilities to ingest (for testing)
        availability_only: if True, skip campsite metadata fetch (daily sync mode)
    """
    api_key = get_env("RECREATION_GOV_API_KEY")

    # Resolve states from regions unless explicitly overridden
    if states is None:
        states = []
        for region in regions:
            states.extend(REGION_STATES.get(region, []))

    with (
        httpx.Client(headers={"apikey": api_key}, timeout=30) as client,
        SessionLocal() as db,
    ):
        facility_ids, _ = ingest_facilities(client, db, states, limit)
        log.info("Ingested %d facilities", len(facility_ids))

        for fid in facility_ids:
            if not availability_only:
                try:
                    ingest_campsites(client, db, fid)
                except Exception as exc:
                    log.error("Campsite ingest failed facility=%s: %s", fid, exc)

            try:
                ingest_availability(client, fid)
            except Exception as exc:
                log.error("Availability ingest failed facility=%s: %s", fid, exc)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Ingest Recreation.gov facilities.")
    parser.add_argument("--regions", nargs="+", default=DEFAULT_REGIONS, metavar="REGION",
                        help=f"Region slugs to ingest (default: {DEFAULT_REGIONS}). "
                             f"Choices: {list(REGION_STATES.keys())}")
    parser.add_argument("--states", nargs="+", default=None, metavar="STATE",
                        help="Explicit state codes — overrides --regions")
    parser.add_argument("--limit", type=int, default=None,
                        help="Max facilities to fetch — useful for testing")
    parser.add_argument("--availability-only", action="store_true",
                        help="Skip campsite metadata, fetch availability only (daily sync mode)")
    args = parser.parse_args()
    run(regions=args.regions, states=args.states, limit=args.limit, availability_only=args.availability_only)
