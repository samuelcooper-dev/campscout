"""
Top-level Prefect orchestrator for CampScout.

Daily sync (Southeast, run twice a day by .github/workflows/daily-sync.yml):
  - availability for the stalest campgrounds first, stopping at a time budget
  - NPS alerts, NOAA forecasts (stored grids, de-duplicated)
  - one transform scoped to the region and to raw rows newer than the last
    successful run, then a materialized-view refresh

Weekly national metadata sync (.github/workflows/weekly-metadata.yml):
  - facilities, campsites, NPS, NOAA for all six regions, no availability

Each ingest is submitted with return_state=True so one source failing does not
abort the run; the transform always runs. Every run is recorded in the
pipeline_runs table, which is what the app's "data as of" label reads. The
process exits non-zero unless every source succeeded, so the workflow fails and
opens an issue.

Run standalone:
    python -m src.flows.pipeline --weather-availability --region southeast
    python -m src.flows.pipeline --national
"""
import argparse
import logging
import sys
from datetime import datetime, timedelta, timezone

from dotenv import load_dotenv
from prefect import flow, get_run_logger

from ..storage.pipeline_runs import finish_run, last_successful_start, start_run
from .noaa import noaa_flow
from .nps import nps_flow
from .rec_gov import rec_gov_flow
from .transform import transform_flow

load_dotenv()

log = logging.getLogger(__name__)

ALL_REGIONS = ["southeast", "northeast", "great_lakes", "plains", "mountain", "pacific_west"]
DEFAULT_AVAILABILITY_REGIONS = ["southeast"]


def _ingest_status(results: list[tuple[str, object]], logger) -> tuple[str, dict]:
    """'success' if every ingest flow passed, else 'partial'; plus a per-source map."""
    per_source = {}
    for name, state in results:
        failed = state.is_failed()
        per_source[name] = "failed" if failed else "ok"
        if failed:
            logger.warning(
                "Ingest flow '%s' failed; transform will still run with the data available", name
            )
        else:
            logger.info("Ingest flow '%s' completed successfully", name)
    status = "partial" if any(v == "failed" for v in per_source.values()) else "success"
    return status, per_source


def _since(kind: str, region: str | None, fallback_days: int) -> datetime:
    """
    Raw rows older than this are not read by the transform: the last successful run's
    start, or `fallback_days` ago when there is none. The fallback keeps a first run
    from loading every old raw row (run scripts/cleanup_stale_data.py to remove them).
    """
    return last_successful_start(kind, region) or datetime.now(timezone.utc) - timedelta(days=fallback_days)


def _refresh_materialized_view(logger) -> bool:
    try:
        import sqlalchemy

        from ..storage.database import SessionLocal

        with SessionLocal() as db:
            db.execute(sqlalchemy.text("REFRESH MATERIALIZED VIEW CONCURRENTLY campground_summary_mv"))
            db.commit()
        logger.info("Materialized view refreshed")
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("MV refresh failed (non-fatal): %s", exc)
        return False


@flow(name="campscout-daily")
def pipeline(
    regions: list[str] = DEFAULT_AVAILABILITY_REGIONS,
    availability_regions: list[str] = DEFAULT_AVAILABILITY_REGIONS,
    availability_only: bool = False,
) -> str:
    """
    Daily pipeline for one region (or all, if several are passed):
      1. Ingest availability (stalest first, time-budgeted), NPS alerts and NOAA weather.
      2. Run the transform once, scoped to the region and to rows newer than the
         last successful run (includes pruning past-date rows).
      3. Refresh the materialized view.

    Returns "success" or "partial". Raises (after recording "failed") on a crash.
    """
    logger = get_run_logger()
    region = regions[0] if len(regions) == 1 else None
    run_id = start_run("daily", region)
    since = _since("daily", region, fallback_days=2)
    logger.info("Daily run region=%s since=%s", region, since)

    try:
        rec_state = rec_gov_flow(
            regions=regions,
            availability_only=availability_only,
            from_db_region=region if availability_only else None,
            return_state=True,
        )
        nps_state = nps_flow(regions=regions, return_state=True)
        noaa_state = noaa_flow(region=region, return_state=True)
        status, per_source = _ingest_status(
            [("rec-gov", rec_state), ("nps", nps_state), ("noaa", noaa_state)], logger
        )

        # Always runs, even if some ingest flows failed.
        transform_flow(region=region, since=since)
        mv_ok = _refresh_materialized_view(logger)
    except Exception:
        finish_run(run_id, "failed")
        raise

    finish_run(run_id, status, {"sources": per_source, "mv_refreshed": mv_ok})
    logger.info("Pipeline complete: %s", status)
    return status


@flow(name="campscout-national-metadata")
def national_metadata_pipeline() -> str:
    """
    Weekly national metadata sync for all 6 regions. Availability is not synced
    here; the daily Southeast job does that.
    """
    logger = get_run_logger()
    run_id = start_run("weekly", None)
    since = _since("weekly", None, fallback_days=8)

    try:
        rec_state = rec_gov_flow(regions=ALL_REGIONS, campsites_only=True, return_state=True)
        nps_state = nps_flow(regions=ALL_REGIONS, return_state=True)

        # Metadata first, so every campground has its NOAA grid before weather is fetched.
        transform_flow(
            steps=["campgrounds", "nps_link", "noaa_bootstrap", "campsites", "alerts", "tags"],
            since=since,
        )
        noaa_state = noaa_flow(return_state=True)
        transform_flow(steps=["weather", "prune_stale"], since=since)

        status, per_source = _ingest_status(
            [("rec-gov", rec_state), ("nps", nps_state), ("noaa", noaa_state)], logger
        )
        mv_ok = _refresh_materialized_view(logger)
    except Exception:
        finish_run(run_id, "failed")
        raise

    finish_run(run_id, status, {"sources": per_source, "mv_refreshed": mv_ok})
    logger.info("National metadata pipeline complete: %s", status)
    return status


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    parser = argparse.ArgumentParser(description="Run the CampScout pipeline.")
    parser.add_argument(
        "--weather-availability",
        action="store_true",
        help="Run daily weather + availability sync.",
    )
    parser.add_argument(
        "--national",
        action="store_true",
        help="Run the weekly national metadata pipeline (all 6 regions, no availability).",
    )
    parser.add_argument(
        "--region",
        type=str,
        choices=ALL_REGIONS,
        help="Run the daily sync for a single region (default: southeast).",
    )
    args = parser.parse_args()

    if args.national:
        result = national_metadata_pipeline()
    else:
        region = args.region or "southeast"
        log.info("Running daily sync for region: %s", region)
        result = pipeline(regions=[region], availability_regions=[region], availability_only=True)

    sys.exit(0 if result == "success" else 1)
