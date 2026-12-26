"""
Sync status endpoint.

GET /status — when the availability job last finished, for the "data as of" label.

The time comes from the pipeline_runs table, which every job writes at the start
and end of a run. Only the availability job counts ("daily" rows are from before
the jobs were split). It does not look at campground rows: those are
touched by the metadata sync even when no availability was refreshed.
"""
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from ...storage.models import PipelineRun
from ...storage.pipeline_runs import OK_STATUSES
from ..deps import get_db
from ..schemas import SyncStatus

router = APIRouter()

# Run kinds that refresh availability.
AVAILABILITY_KINDS = ("availability", "daily")

# Older than this and the app tells the user the data may be out of date.
STALE_AFTER_HOURS = 36


def build_status(last_sync_at: datetime | None, now: datetime | None = None) -> SyncStatus:
    """Turn the last successful sync time into the API response."""
    if last_sync_at is None:
        return SyncStatus(last_sync_at=None, age_hours=None, stale=True, stale_after_hours=STALE_AFTER_HOURS)
    now = now or datetime.now(timezone.utc)
    if last_sync_at.tzinfo is None:
        last_sync_at = last_sync_at.replace(tzinfo=timezone.utc)
    age_hours = max((now - last_sync_at).total_seconds() / 3600, 0.0)
    return SyncStatus(
        last_sync_at=last_sync_at,
        age_hours=round(age_hours, 1),
        stale=age_hours > STALE_AFTER_HOURS,
        stale_after_hours=STALE_AFTER_HOURS,
    )


@router.get("/status", response_model=SyncStatus)
def get_status(response: Response, db: Annotated[Session, Depends(get_db)]) -> SyncStatus:
    try:
        last = db.execute(
            select(func.max(PipelineRun.finished_at)).where(
                PipelineRun.kind.in_(AVAILABILITY_KINDS), PipelineRun.status.in_(OK_STATUSES)
            )
        ).scalar()
    except DBAPIError:
        # The pipeline_runs table is created by the first sync run (or migration 008).
        db.rollback()
        last = None
    response.headers["Cache-Control"] = "public, max-age=60"
    return build_status(last)
