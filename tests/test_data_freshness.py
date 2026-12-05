"""Data freshness: the time-budgeted pool, NOAA grid de-duplication, weather row
building and the /api/status endpoint.

No test touches the real database or any external API.
"""
import os
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

# Importing the app builds a (lazy) SQLAlchemy engine, which needs a URL.
os.environ.setdefault("DATABASE_URL", "postgresql://user:password@localhost:5432/campscout")

from src.api import main  # noqa: E402
from src.api.deps import get_db  # noqa: E402
from src.api.routes.status import STALE_AFTER_HOURS, build_status  # noqa: E402
from src.flows import noaa as noaa_flow_module  # noqa: E402
from src.flows.pool import run_bounded  # noqa: E402
from src.transform.run import build_weather_rows  # noqa: E402

NOW = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)


# ── Time-budgeted pool ─────────────────────────────────────────────────────


def test_pool_stops_starting_new_items_when_the_budget_is_spent():
    t = [0.0]

    def work(_item):
        t[0] += 10  # each item "takes" 10 seconds on the fake clock

    result = run_bounded(list(range(10)), work, workers=1, budget_seconds=25, clock=lambda: t[0])

    assert result.succeeded == [0, 1, 2]
    assert result.not_started == [3, 4, 5, 6, 7, 8, 9]
    assert result.budget_exhausted
    assert result.failed == []


def test_pool_without_a_budget_runs_everything():
    result = run_bounded(list(range(20)), lambda i: i, workers=4)

    assert sorted(result.succeeded) == list(range(20))
    assert not result.budget_exhausted


def test_pool_keeps_going_after_one_item_fails():
    def work(i):
        if i == 2:
            raise RuntimeError("boom")

    result = run_bounded([0, 1, 2, 3, 4], work, workers=2)

    assert sorted(result.succeeded) == [0, 1, 3, 4]
    assert [item for item, _ in result.failed] == [2]


def test_pool_starts_items_in_the_order_given():
    started = []
    run_bounded(list(range(8)), started.append, workers=1)

    assert started == list(range(8))


# ── NOAA grids ─────────────────────────────────────────────────────────────


@pytest.fixture
def campgrounds_db(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE campgrounds (id INTEGER PRIMARY KEY, region_id TEXT, "
            "noaa_grid_id TEXT, noaa_forecast_url TEXT)"
        ))
        conn.execute(text(
            "INSERT INTO campgrounds VALUES "
            "(1, 'southeast', 'FFC/64/133', 'https://api.weather.gov/gridpoints/FFC/64/133/forecast'),"
            "(2, 'southeast', 'FFC/64/133', 'https://api.weather.gov/gridpoints/FFC/64/133/forecast'),"
            "(3, 'southeast', 'FFC/65/133', 'https://api.weather.gov/gridpoints/FFC/65/133/forecast'),"
            "(4, 'southeast', NULL, NULL),"
            "(5, 'mountain',  'BOU/10/10',  'https://api.weather.gov/gridpoints/BOU/10/10/forecast')"
        ))
    monkeypatch.setattr(noaa_flow_module, "SessionLocal", sessionmaker(bind=engine))
    return engine


def test_campgrounds_sharing_a_grid_are_fetched_once(campgrounds_db):
    grids = noaa_flow_module.load_grids.fn("southeast")

    assert sorted(grids) == ["FFC/64/133", "FFC/65/133"]  # 3 campgrounds, 2 grids, no NULL grid


def test_grids_are_limited_to_the_requested_region(campgrounds_db):
    assert list(noaa_flow_module.load_grids.fn("mountain")) == ["BOU/10/10"]
    assert len(noaa_flow_module.load_grids.fn(None)) == 3


def test_recently_fetched_grids_are_skipped():
    grids = {"A": "url-a", "B": "url-b", "C": "url-c"}
    last = {"A": NOW - timedelta(hours=2), "B": NOW - timedelta(hours=7)}  # C was never fetched

    stale = noaa_flow_module.select_stale_grids(grids, last, NOW)

    assert sorted(stale) == ["B", "C"]


# ── Weather rows ───────────────────────────────────────────────────────────


def _raw(grid_id, temp, fetched_at):
    period = {
        "startTime": "2026-12-06T06:00:00-05:00",
        "isDaytime": True,
        "temperature": temp,
        "probabilityOfPrecipitation": {"value": 20},
        "windSpeed": "5 mph",
        "windDirection": "N",
        "shortForecast": "Sunny",
        "detailedForecast": "Sunny.",
    }
    return SimpleNamespace(grid_id=grid_id, fetched_at=fetched_at, payload={"periods": [period]})


def test_one_forecast_fans_out_to_every_campground_on_the_grid():
    rows = build_weather_rows([_raw("G", 55, NOW)], {"G": [1, 2, 3]})

    assert sorted(r["campground_id"] for r in rows) == [1, 2, 3]
    assert all(r["forecast_date"] == date(2026, 12, 6) and r["temperature_f"] == 55 for r in rows)


def test_a_newer_forecast_replaces_an_older_one_for_the_same_day():
    older, newer = _raw("G", 40, NOW - timedelta(hours=8)), _raw("G", 55, NOW)

    rows = build_weather_rows([older, newer], {"G": [1]})  # raw rows come oldest first

    assert [r["temperature_f"] for r in rows] == [55]


def test_forecasts_for_unknown_grids_are_ignored():
    assert build_weather_rows([_raw("OTHER", 50, NOW)], {"G": [1]}) == []


# ── /api/status ────────────────────────────────────────────────────────────


def test_status_reports_age_in_hours():
    s = build_status(NOW - timedelta(hours=5, minutes=30), now=NOW)

    assert s.age_hours == 5.5
    assert s.stale is False


def test_status_is_stale_after_36_hours():
    assert build_status(NOW - timedelta(hours=STALE_AFTER_HOURS - 1), now=NOW).stale is False
    assert build_status(NOW - timedelta(hours=STALE_AFTER_HOURS + 1), now=NOW).stale is True


def test_status_with_no_sync_is_stale_with_no_time():
    s = build_status(None, now=NOW)

    assert s.last_sync_at is None and s.age_hours is None and s.stale is True


class _FakeDb:
    def __init__(self, value=None, error=None):
        self.value, self.error, self.rolled_back = value, error, False

    def execute(self, _query):
        if self.error:
            raise self.error
        return SimpleNamespace(scalar=lambda: self.value)

    def rollback(self):
        self.rolled_back = True


def _get_status(fake_db):
    main.app.dependency_overrides[get_db] = lambda: fake_db
    try:
        return TestClient(main.app).get("/api/status")
    finally:
        main.app.dependency_overrides.pop(get_db, None)


def test_status_endpoint_returns_the_last_finished_sync():
    resp = _get_status(_FakeDb(value=datetime.now(timezone.utc) - timedelta(hours=3)))

    assert resp.status_code == 200
    body = resp.json()
    assert 2.9 <= body["age_hours"] <= 3.2
    assert body["stale"] is False
    assert body["stale_after_hours"] == 36


def test_status_endpoint_survives_a_missing_pipeline_runs_table():
    db = _FakeDb(error=DBAPIError("SELECT", {}, Exception("relation pipeline_runs does not exist")))

    resp = _get_status(db)

    assert resp.status_code == 200
    assert resp.json()["last_sync_at"] is None and resp.json()["stale"] is True
    assert db.rolled_back
