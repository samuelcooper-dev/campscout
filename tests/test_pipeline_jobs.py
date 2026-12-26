"""The three jobs: run status, exit code, logs, pipeline_runs records and workflows.

No real database, API or Prefect server: flows are called as plain functions.
"""
import io
import logging
from pathlib import Path

import httpx
import pytest
import yaml
from fastapi import Response

from tests.test_pipeline_sync import TODAY, db, fake_api, fast_clock, serve  # noqa: F401
from src.api.routes import status as status_route
from src.flows import noaa, nps, pipeline, rec_gov
from src.storage import pipeline_runs

WORKFLOWS = Path(__file__).parent.parent / ".github" / "workflows"


@pytest.fixture
def job(db, monkeypatch):  # noqa: F811
    monkeypatch.setattr(pipeline_runs, "SessionLocal", db.Session)
    monkeypatch.setattr(pipeline_runs, "engine", db.engine)
    monkeypatch.setattr(pipeline, "availability_job", pipeline.availability_job.fn)
    monkeypatch.setattr(pipeline, "conditions_job", pipeline.conditions_job.fn)
    monkeypatch.setattr(pipeline, "rec_gov_flow", rec_gov.rec_gov_flow.fn)
    monkeypatch.setattr(rec_gov, "load_stale_facility_ids", rec_gov.load_stale_facility_ids.fn)
    monkeypatch.setattr(pipeline, "transform_flow", lambda **kw: None)
    app_logger = logging.getLogger("src")
    saved = (app_logger.handlers[:], app_logger.level, app_logger.propagate)
    yield db
    app_logger.handlers[:], app_logger.propagate = saved[0], saved[2]
    app_logger.setLevel(saved[1])


def last_run(database):
    with database.Session() as session:
        run = session.query(pipeline_runs.PipelineRun).order_by(pipeline_runs.PipelineRun.id.desc()).first()
        return run.kind, run.status, run.counts


def add_campgrounds(database, n):
    for i in range(1, n + 1):
        database.add_campground(i)


def failing_for(facility_ids):
    ok = serve({f"{i}-s1": {TODAY: "Available"} for i in range(1, 100)})

    def handler(request):
        if request.url.path.split("/")[-2] in facility_ids:
            return httpx.Response(500)
        return ok(request)

    return handler


@pytest.mark.parametrize("failing,expected,exit_code", [
    (0, "success", 0),
    (1, "success", 0),    # 5% of 20
    (2, "partial", 1),
    (10, "partial", 1),   # exactly half
    (11, "failed", 1),
    (20, "failed", 1),
])
def test_forced_fetch_failures_set_the_status_and_exit_code(job, monkeypatch, failing, expected, exit_code):
    add_campgrounds(job, 20)
    fake_api(monkeypatch, failing_for({f"F{i}" for i in range(1, failing + 1)}))

    assert pipeline.main(["--job", "availability"]) == exit_code

    kind, status, counts = last_run(job)
    assert (kind, status) == ("availability", expected)
    assert counts["sources"]["availability"] == {"ok": 20 - failing, "failed": failing, "not_started": 0,
                                                  "status": expected}


def test_availability_run_records_coverage_and_logs_a_summary(job, monkeypatch, capsys):
    add_campgrounds(job, 4)
    job.add_campground(9, sites=())
    fake_api(monkeypatch, failing_for({"F1"}))
    out = io.StringIO()
    monkeypatch.setattr("sys.stdout", out)

    pipeline.main(["--job", "availability"])

    _, _, counts = last_run(job)
    assert counts["coverage"]["campgrounds_with_campsites"] == 4
    assert counts["coverage"]["availability_fetched_24h"] == 3
    assert counts["coverage"]["availability_past_rows"] == 0
    log_text = out.getvalue()
    assert "Run summary: job=availability status=partial" in log_text
    assert "availability: 3 ok, 1 failed, 0 not started" in log_text


def test_one_conditions_source_failing_is_partial_and_the_other_still_runs(job, monkeypatch):
    def broken(**kw):
        raise RuntimeError("NPS down")

    monkeypatch.setattr(pipeline, "nps_flow", broken)
    monkeypatch.setattr(pipeline, "noaa_flow", lambda **kw: {"ok": 5, "failed": 0})

    assert pipeline.main(["--job", "conditions"]) == 1

    kind, status, counts = last_run(job)
    assert (kind, status) == ("conditions", "partial")
    assert counts["sources"]["noaa"]["ok"] == 5
    assert counts["sources"]["nps"]["status"] == "failed"


def test_nps_and_noaa_report_their_failures(monkeypatch):
    def fake_get(client, url, **kw):
        if kw["params"]["parkCode"] == "bad":
            raise RuntimeError("boom")
        return {"data": []}

    class NullSession:
        def __getattr__(self, name):
            return lambda *a, **kw: self

    monkeypatch.setattr(nps.nps_ingest, "_get", fake_get)
    monkeypatch.setattr(nps.nps_ingest.time, "sleep", lambda s: None)

    assert nps.nps_ingest.ingest_alerts(None, NullSession(), ["ok", "bad"]) == (1, 1)

    monkeypatch.setattr(noaa, "load_grids", lambda region=None: {"G": "u"})
    monkeypatch.setattr(noaa, "load_last_fetched", lambda: {})
    monkeypatch.setattr(noaa, "fetch_grids", lambda grids, workers: (0, 1))
    assert noaa.noaa_flow.fn() == {"ok": 0, "failed": 1}


def test_data_as_of_follows_the_availability_job_and_accepts_old_daily_rows(job):
    def newest():
        with job.Session() as session:
            return status_route.get_status(Response(), session).last_sync_at

    def finish(kind, status="success"):
        run_id = pipeline_runs.start_run(kind, "southeast")
        pipeline_runs.finish_run(run_id, status)
        with job.Session() as session:
            return session.get(pipeline_runs.PipelineRun, run_id).finished_at

    daily = finish("daily")
    assert newest().replace(tzinfo=None) == daily.replace(tzinfo=None)
    availability = finish("availability", "partial")
    finish("conditions")
    finish("metadata")
    finish("availability", "failed")
    assert newest().replace(tzinfo=None) == availability.replace(tzinfo=None)


def test_workflows_parse_and_each_job_has_its_own_concurrency_group():
    parsed = {p.name: yaml.safe_load(p.read_text(encoding="utf-8")) for p in WORKFLOWS.glob("*.yml")}

    assert sorted(parsed) == ["availability-sync.yml", "conditions-sync.yml", "weekly-metadata.yml"]
    assert len({w["concurrency"]["group"] for w in parsed.values()}) == 3
    for name, job_name in [("availability-sync.yml", "availability"), ("conditions-sync.yml", "conditions"),
                           ("weekly-metadata.yml", "metadata")]:
        commands = [s.get("run", "") for j in parsed[name]["jobs"].values() for s in j["steps"]]
        assert f"python -m src.flows.pipeline --job {job_name}" in commands
