"""Helpers for the pipeline_runs table."""
import logging
from datetime import datetime, timezone

from sqlalchemy import select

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
