"""Helpers for the pipeline_runs table."""
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import DateTime, bindparam, select, text

from .database import SessionLocal, engine
from .models import PipelineRun

log = logging.getLogger(__name__)

# A run in these states produced fresh data; "partial" means a source failed but the transform finished.
OK_STATUSES = ("success", "partial")


def ensure_table() -> None:
    PipelineRun.__table__.create(bind=engine, checkfirst=True)


def start_run(kind: str, region: str | None) -> int | None:
    """Insert a 'running' row. Returns its id, or None if bookkeeping fails (never fatal)."""
    try:
        ensure_table()
        with SessionLocal() as db:
            run = PipelineRun(kind=kind, region=region, status="running")
            db.add(run)
            db.commit()
            return run.id
    except Exception as exc:  # noqa: BLE001
        log.warning("Could not record pipeline run start: %s", exc)
        return None


def finish_run(run_id: int | None, status: str, counts: dict | None = None) -> None:
    if run_id is None:
        return
    try:
        with SessionLocal() as db:
            run = db.get(PipelineRun, run_id)
            run.status = status
            run.finished_at = datetime.now(timezone.utc)
            run.counts = counts
            db.commit()
    except Exception as exc:  # noqa: BLE001
        log.warning("Could not record pipeline run end: %s", exc)


def last_successful_start(kind: str, region: str | None) -> datetime | None:
    """Start time of the last finished run of this kind/region, used to scope the transform."""
    try:
        with SessionLocal() as db:
            q = select(PipelineRun.started_at).where(
                PipelineRun.kind == kind, PipelineRun.status.in_(OK_STATUSES)
            )
            if region:
                q = q.where(PipelineRun.region == region)
            return db.execute(q.order_by(PipelineRun.started_at.desc()).limit(1)).scalar()
    except Exception as exc:  # noqa: BLE001
        log.warning("Could not read last successful run: %s", exc)
        return None


def coverage(region: str | None = None) -> dict:
    """
    How much of the region (all regions when None) has data: campsites, availability
    and weather fetched in the last 24 hours, and past rows that should have been pruned.
    """
    where = "WHERE c.region_id = :region" if region else ""
    query = text(
        "SELECT count(*), "
        "  sum(CASE WHEN has_sites THEN 1 ELSE 0 END), "
        "  sum(CASE WHEN has_sites AND availability_fetched_at >= :cutoff THEN 1 ELSE 0 END), "
        "  sum(CASE WHEN weather_fetched_at >= :cutoff THEN 1 ELSE 0 END) "
        "FROM (SELECT c.availability_fetched_at, c.weather_fetched_at, "
        "        EXISTS (SELECT 1 FROM campsites s WHERE s.campground_id = c.id) AS has_sites "
        f"      FROM campgrounds c {where}) t"
    ).bindparams(bindparam("cutoff", type_=DateTime(timezone=True)))
    params = {"cutoff": datetime.now(timezone.utc) - timedelta(hours=24)}
    if region:
        params["region"] = region

    with SessionLocal() as db:
        total, with_sites, availability, weather = db.execute(query, params).one()
        past = db.execute(text("SELECT count(*) FROM availability_snapshots WHERE date < CURRENT_DATE")).scalar()
    return {
        "campgrounds": total,
        "campgrounds_with_campsites": with_sites or 0,
        "availability_fetched_24h": availability or 0,
        "weather_fetched_24h": weather or 0,
        "availability_past_rows": past,
    }
