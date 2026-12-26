"""
Prefect flow wrapping Recreation.gov ingestion.

The facility list is a @task with retries; per-facility work runs in a bounded pool.
The flow mirrors the run() logic in src/ingestion/recreation_gov.py —
it does not duplicate any business logic.

Run standalone:
    python -m src.flows.rec_gov
"""
import logging
from datetime import datetime, timedelta, timezone

import httpx
from dotenv import load_dotenv
from prefect import flow, task
from sqlalchemy import DateTime, bindparam, text

from ..ingestion.recreation_gov import (
    AVAILABILITY_MIN_AGE_HOURS,
    DEFAULT_REGIONS,
    REGION_STATES,
    ingest_availability,
    ingest_campsites,
    ingest_facilities,
)
from ..ingestion.env import get_env, get_int_env
from ..storage.database import SessionLocal
from ..transform.run import apply_facility_availability
from .pool import run_bounded

load_dotenv()

log = logging.getLogger(__name__)


@task(name="rec-gov-fetch-facilities", retries=2, retry_delay_seconds=30)
def fetch_facilities(states: list[str], limit: int | None) -> tuple[list[str], list[str]]:
    """Fetch all campground facilities for the given states; returns (IDs, failed states)."""
    api_key = get_env("RECREATION_GOV_API_KEY")
    with (
        httpx.Client(headers={"apikey": api_key}, timeout=30) as client,
        SessionLocal() as db,
    ):
        return ingest_facilities(client, db, states, limit)


def process_one_facility(
    facility_id: str, availability_only: bool = False, campsites_only: bool = False
) -> None:
    """
    Process a single facility: fetch campsites (optional) and availability (optional).
    Raises if anything failed, so the pool can count it.

    Availability is applied straight after it is fetched, so a run stopped by its
    time budget keeps everything it fetched.
    """
    api_key = get_env("RECREATION_GOV_API_KEY")
    errors: list[str] = []
    with httpx.Client(headers={"apikey": api_key}, timeout=30) as client:
        if not availability_only:
            try:
                # The session takes a connection only when the fetched sites are written.
                with SessionLocal() as db:
                    ingest_campsites(client, db, facility_id)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"campsites: {exc}")

        if not campsites_only:
            failed_months = ingest_availability(client, facility_id)
            with SessionLocal() as db:
                apply_facility_availability(db, facility_id)
            if failed_months:
                errors.append(f"availability: {len(failed_months)} month(s) failed")

    if errors:
        raise RuntimeError(f"facility {facility_id}: {'; '.join(errors)}")


DEFAULT_WORKERS = 6
DEFAULT_TIME_BUDGET_MIN = 30


@task(name="rec-gov-load-stale-facilities", retries=2, retry_delay_seconds=30)
def load_stale_facility_ids(region: str, min_age_hours: float = AVAILABILITY_MIN_AGE_HOURS) -> list[str]:
    """
    Facility IDs for `region` taken from the campgrounds table (no RIDB paging),
    stalest first: never-fetched campgrounds, then oldest availability_fetched_at.
    Campgrounds without campsites, or fetched within `min_age_hours`, are left out.
    """
    cutoff = datetime.now(timezone.utc) - timedelta(hours=min_age_hours)
    query = text(
        "SELECT rec_facility_id FROM campgrounds c "
        "WHERE region_id = :region AND rec_facility_id IS NOT NULL "
        "AND EXISTS (SELECT 1 FROM campsites s WHERE s.campground_id = c.id) "
        "AND (availability_fetched_at IS NULL OR availability_fetched_at < :cutoff) "
        "ORDER BY availability_fetched_at ASC NULLS FIRST, id"
    ).bindparams(bindparam("cutoff", type_=DateTime(timezone=True)))
    with SessionLocal() as db:
        rows = db.execute(query, {"region": region, "cutoff": cutoff}).fetchall()
    return [row[0] for row in rows]


def _counts(result) -> dict:
    return {"ok": len(result.succeeded), "failed": len(result.failed), "not_started": len(result.not_started)}


def run_availability(
    facility_ids: list[str],
    workers: int,
    budget_seconds: float,
    process=process_one_facility,
):
    """Fetch availability for `facility_ids` in order, stopping cleanly at the time budget."""
    result = run_bounded(
        facility_ids,
        lambda fid: process(fid, True),
        workers=workers,
        budget_seconds=budget_seconds,
    )
    log.info(
        "Availability: %d done, %d failed, %d left for the next run%s",
        len(result.succeeded), len(result.failed), len(result.not_started),
        " (time budget reached)" if result.budget_exhausted else "",
    )
    return result


@flow(name="rec-gov-ingest")
def rec_gov_flow(
    regions: list[str] = DEFAULT_REGIONS,
    states: list[str] | None = None,
    limit: int | None = None,
    availability_only: bool = False,
    from_db_region: str | None = None,
    campsites_only: bool = False,
) -> dict:
    """
    Ingest Recreation.gov facilities, campsites, and availability.

    With `from_db_region` (the availability job) facility IDs come from the
    campgrounds table, stalest first, and the run stops cleanly at the time budget
    (AVAILABILITY_TIME_BUDGET_MIN, default 30) so the next run continues.

    Args:
        regions: region slugs to ingest (resolved to state lists)
        states: explicit state override (takes precedence over regions)
        limit: max facilities — useful for testing
        availability_only: if True, skip campsite metadata fetch
        campsites_only: if True, skip availability (weekly metadata sync)

    Returns {source name: {"ok": n, "failed": n, ...}}.
    """
    if from_db_region:
        facility_ids = load_stale_facility_ids(from_db_region)
        log.info("Availability queue: %d facilities (region=%s)", len(facility_ids), from_db_region)
        result = run_availability(
            facility_ids,
            workers=get_int_env("AVAILABILITY_WORKERS", DEFAULT_WORKERS),
            budget_seconds=get_int_env("AVAILABILITY_TIME_BUDGET_MIN", DEFAULT_TIME_BUDGET_MIN) * 60,
        )
        return {"availability": _counts(result)}

    if states is None:
        states = []
        for region in regions:
            states.extend(REGION_STATES.get(region, []))

    facility_ids, failed_states = fetch_facilities(states, limit)
    log.info("Processing %d facilities (availability_only=%s)", len(facility_ids), availability_only)

    result = run_bounded(
        facility_ids,
        lambda fid: process_one_facility(fid, availability_only, campsites_only),
        workers=get_int_env("RECGOV_WORKERS", DEFAULT_WORKERS),
    )
    log.info("Facilities processed: %d ok, %d failed", len(result.succeeded), len(result.failed))
    return {
        "facility_states": {"ok": len(states) - len(failed_states), "failed": len(failed_states)},
        "campsites" if campsites_only else "facilities": _counts(result),
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    rec_gov_flow()
