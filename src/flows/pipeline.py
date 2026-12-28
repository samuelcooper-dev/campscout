"""
Top-level Prefect orchestrator for CampScout: three scheduled jobs.

  availability  twice a day  (.github/workflows/availability-sync.yml)
      availability for the stalest campgrounds that have campsites, applied as
      each one is fetched, stopping at a time budget; past rows pruned.
  conditions    every 6 hours  (.github/workflows/conditions-sync.yml)
      NPS campgrounds and alerts, NOAA forecasts; alerts and weather transformed.
  metadata      weekly  (.github/workflows/weekly-metadata.yml)
      facilities, campsites and NPS data for all six regions, tags, NOAA grids.

Each job is recorded in pipeline_runs under its own kind, with per-source counts
and coverage. A run is "success" with up to 5% of its items failed, "partial"
above that, and "failed" above 50% or when nothing succeeded. The process exits
non-zero if the run or any one source in it is "failed", so the workflow fails and
opens an issue; any other "partial" run shows as a warning on the workflow run.

Run standalone:
    python -m src.flows.pipeline --job availability --region southeast
    python -m src.flows.pipeline --job conditions --region southeast
    python -m src.flows.pipeline --job metadata
"""
import argparse
import logging
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Callable

from dotenv import load_dotenv
from prefect import flow

from ..storage.pipeline_runs import coverage, finish_run, last_successful_start, start_run
from .logs import configure_logging
from .noaa import noaa_flow
from .nps import nps_flow
from .rec_gov import rec_gov_flow
from .transform import transform_flow

load_dotenv()

# Named explicitly: under `python -m` __name__ is "__main__", outside the "src" logger.
log = logging.getLogger("src.flows.pipeline")

ALL_REGIONS = ["southeast", "northeast", "great_lakes", "plains", "mountain", "pacific_west"]
DEFAULT_REGION = "southeast"


def source_status(ok: int, failed: int) -> str:
    """success up to 5% failed, partial above, failed above 50% or when nothing succeeded."""
    total = ok + failed
    if total == 0:
        return "success"  # nothing was due
    if ok == 0 or failed / total > 0.5:
        return "failed"
    if failed / total > 0.05:
        return "partial"
    return "success"


def run_status(sources: dict[str, dict]) -> str:
    statuses = {s["status"] for s in sources.values()}
    if statuses <= {"success"}:
        return "success"
    return "failed" if statuses == {"failed"} else "partial"


class _Run:
    """Collects per-source counts; a step that raises is one failed source, not the end of the run."""

    def __init__(self, job: str, region: str | None):
        self.job, self.region = job, region
        self.sources: dict[str, dict] = {}
        self.started = time.monotonic()
        self.run_id = start_run(job, region)

    def step(self, name: str, fn: Callable[[], dict | None]) -> None:
        """
        Run one step. It returns {source: {"ok", "failed"}} for an ingest, or None
        for a transform, which is only recorded when it fails.
        """
        try:
            result = fn()
        except Exception as exc:  # noqa: BLE001
            log.exception("Step '%s' failed: %s", name, exc)
            result = {name: {"ok": 0, "failed": 1}}
        for source, counts in (result or {}).items():
            self.sources[source] = {**counts, "status": source_status(counts["ok"], counts["failed"])}

    def finish(self) -> str:
        """
        Record and log the run. Returns the status that decides the exit code: "failed"
        if any one source failed, even when the run is recorded as "partial".
        """
        status = run_status(self.sources)
        counts: dict = {"sources": self.sources, "duration_seconds": round(time.monotonic() - self.started)}
        try:
            counts["coverage"] = coverage(self.region)
        except Exception as exc:  # noqa: BLE001
            log.warning("Could not measure coverage: %s", exc)
        finish_run(self.run_id, status, counts)

        log.info("Run summary: job=%s status=%s duration=%ds", self.job, status, counts["duration_seconds"])
        for source, c in self.sources.items():
            log.info(
                "  %s: %d ok, %d failed, %d not started (%s)",
                source, c["ok"], c["failed"], c.get("not_started", 0), c["status"],
            )
        log.info("  coverage: %s", counts.get("coverage", "unavailable"))
        if any(c["status"] == "failed" for c in self.sources.values()):
            return "failed"
        return status


def _since(job: str, region: str | None, fallback_days: int) -> datetime:
    """
    Raw rows older than this are not read by the transform: the last successful run's
    start, or `fallback_days` ago when there is none. The fallback keeps a first run
    from loading every old raw row (run scripts/cleanup_stale_data.py to remove them).
    """
    return last_successful_start(job, region) or datetime.now(timezone.utc) - timedelta(days=fallback_days)


def _transform(run: _Run, steps: list[str], region: str | None = None, since: datetime | None = None) -> None:
    """Run transform steps one at a time so one failing does not block the rest."""
    for name in steps:
        run.step(f"transform_{name}", lambda name=name: transform_flow(steps=[name], region=region, since=since))


@flow(name="campscout-availability")
def availability_job(region: str = DEFAULT_REGION) -> str:
    run = _Run("availability", region)
    run.step("availability", lambda: rec_gov_flow(from_db_region=region))
    _transform(run, ["prune_stale"], region=region)
    return run.finish()


@flow(name="campscout-conditions")
def conditions_job(region: str = DEFAULT_REGION) -> str:
    since = _since("conditions", region, fallback_days=2)
    run = _Run("conditions", region)
    # The alerts transform joins on the NPS campground records, so both are ingested.
    run.step("nps", lambda: nps_flow(regions=[region]))
    run.step("noaa", lambda: {"noaa": noaa_flow(region=region)})
    _transform(run, ["alerts", "weather", "prune_stale"], region=region, since=since)
    return run.finish()


@flow(name="campscout-metadata")
def metadata_job() -> str:
    since = _since("metadata", None, fallback_days=8)
    run = _Run("metadata", None)
    run.step("rec_gov", lambda: rec_gov_flow(regions=ALL_REGIONS, campsites_only=True))
    run.step("nps", lambda: nps_flow(regions=ALL_REGIONS))
    # "weather" takes the forecasts noaa_bootstrap stores for new campgrounds.
    _transform(
        run,
        ["campgrounds", "nps_link", "noaa_bootstrap", "campsites", "alerts", "weather", "tags"],
        since=since,
    )
    return run.finish()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a CampScout pipeline job.")
    parser.add_argument("--job", required=True, choices=["availability", "conditions", "metadata"])
    parser.add_argument("--region", choices=ALL_REGIONS, default=DEFAULT_REGION,
                        help="Region for availability and conditions (metadata always covers all).")
    args = parser.parse_args(argv)
    configure_logging()

    if args.job == "metadata":
        status = metadata_job()
    elif args.job == "conditions":
        status = conditions_job(args.region)
    else:
        status = availability_job(args.region)
    if status == "partial":
        # GitHub Actions shows this line as a warning on the run.
        print(f"::warning::The {args.job} run was partial; see the run summary.", flush=True)
    return 1 if status == "failed" else 0


if __name__ == "__main__":
    sys.exit(main())
