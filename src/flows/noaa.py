"""
Prefect flow wrapping NOAA forecast ingestion.

The campgrounds table already stores each campground's NOAA grid and forecast
URL (resolved once by the transform's noaa_bootstrap step). This flow therefore
skips the Points API entirely: it fetches each distinct grid forecast once, skips
grids fetched recently, and uses a bounded worker pool.

Run standalone:
    python -m src.flows.noaa [--region southeast]
"""
import argparse
import logging
from datetime import datetime, timedelta, timezone

import httpx
from dotenv import load_dotenv
from prefect import flow, task
from sqlalchemy import text

from ..ingestion.env import get_env, get_int_env
from ..ingestion.noaa import fetch_forecast_payload, store_forecast
from ..storage.database import SessionLocal
from .pool import run_bounded

load_dotenv()

log = logging.getLogger(__name__)

DEFAULT_WORKERS = 6
MIN_AGE_HOURS = 5  # under the 6 hour schedule, so cron jitter does not skip a run


@task(name="noaa-load-grids", retries=2, retry_delay_seconds=30)
def load_grids(region: str | None = None) -> dict[str, str]:
    """
    Return {grid_id: forecast_url} for the campgrounds in `region` (all regions
    when None). Campgrounds sharing a grid collapse into a single entry.
    """
    sql = (
        "SELECT noaa_grid_id, MIN(noaa_forecast_url) FROM campgrounds "
        "WHERE noaa_grid_id IS NOT NULL AND noaa_forecast_url IS NOT NULL"
    )
    params: dict = {}
    if region:
        sql += " AND region_id = :region"
        params["region"] = region
    sql += " GROUP BY noaa_grid_id ORDER BY noaa_grid_id"
    with SessionLocal() as db:
        rows = db.execute(text(sql), params).fetchall()
    grids = {row[0]: row[1] for row in rows}
    log.info("Loaded %d distinct NOAA grids (region=%s)", len(grids), region or "all")
    return grids


def select_stale_grids(
    grids: dict[str, str],
    last_fetched: dict[str, datetime],
    now: datetime,
    min_age_hours: float = MIN_AGE_HOURS,
) -> dict[str, str]:
    """Drop grids whose forecast was fetched less than `min_age_hours` ago."""
    cutoff = now - timedelta(hours=min_age_hours)
    return {
        grid_id: url
        for grid_id, url in grids.items()
        if last_fetched.get(grid_id) is None or last_fetched[grid_id] < cutoff
    }


@task(name="noaa-last-fetched")
def load_last_fetched() -> dict[str, datetime]:
    with SessionLocal() as db:
        rows = db.execute(
            # Raw rows are deleted once transformed, so read the campground timestamp instead.
            text(
                "SELECT noaa_grid_id, MAX(weather_fetched_at) FROM campgrounds "
                "WHERE noaa_grid_id IS NOT NULL GROUP BY noaa_grid_id"
            )
        ).fetchall()
    return {row[0]: row[1] for row in rows}


def _fetch_one(client: httpx.Client, grid_id: str, forecast_url: str) -> None:
    payload = fetch_forecast_payload(client, forecast_url)
    with SessionLocal() as db:
        store_forecast(db, grid_id, payload)
        db.execute(
            text(
                "UPDATE campgrounds SET weather_fetched_at = now(), weather_stale = false "
                "WHERE noaa_grid_id = :g"
            ),
            {"g": grid_id},
        )
        db.commit()


@task(name="noaa-fetch-grids")
def fetch_grids(grids: dict[str, str], workers: int) -> tuple[int, int]:
    """Fetch every grid in `grids`; returns (succeeded, failed). One failure never stops the rest."""
    ua = get_env("NOAA_USER_AGENT", "campscout")
    with httpx.Client(
        headers={"User-Agent": ua, "Accept": "application/geo+json"},
        timeout=15,
        follow_redirects=True,
    ) as client:
        result = run_bounded(
            list(grids.items()),
            lambda item: _fetch_one(client, item[0], item[1]),
            workers=workers,
        )
    for (grid_id, _), exc in result.failed:
        log.warning("NOAA forecast failed grid=%s: %s", grid_id, exc)
    if result.failed:
        # The last forecast stays; the app says it may be outdated.
        with SessionLocal() as db:
            for (grid_id, _), _exc in result.failed:
                db.execute(
                    text("UPDATE campgrounds SET weather_stale = true WHERE noaa_grid_id = :g"),
                    {"g": grid_id},
                )
            db.commit()
    return len(result.succeeded), len(result.failed)


@flow(name="noaa-ingest")
def noaa_flow(region: str | None = None) -> dict:
    """
    Refresh NOAA forecasts for the campgrounds in `region` (all when None).

    Grids with a forecast newer than 5 hours are skipped. Failures are
    non-fatal: the campground keeps its last forecast.
    Returns {"ok": n, "failed": n} counted in grids.
    """
    grids = load_grids(region)
    if not grids:
        log.warning("No NOAA grids found in DB — NOAA ingest skipped")
        return {"ok": 0, "failed": 0}

    stale = select_stale_grids(grids, load_last_fetched(), datetime.now(timezone.utc))
    log.info("%d of %d grids need a refresh", len(stale), len(grids))
    if not stale:
        return {"ok": 0, "failed": 0}

    workers = get_int_env("NOAA_WORKERS", DEFAULT_WORKERS)
    ok, failed = fetch_grids(stale, workers)
    log.info("NOAA grids fetched: %d ok, %d failed", ok, failed)
    return {"ok": ok, "failed": failed}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Refresh NOAA forecasts.")
    parser.add_argument("--region", default=None)
    noaa_flow(parser.parse_args().region)
