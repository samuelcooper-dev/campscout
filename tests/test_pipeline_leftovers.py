"""Park alerts are updated when NPS edits them, and failed forecasts are flagged stale."""
import os

from sqlalchemy import create_engine, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("DATABASE_URL", "postgresql://user:password@localhost:5432/campscout")

from src.flows import noaa  # noqa: E402
from src.transform.run import alert_upsert  # noqa: E402


def test_an_edited_alert_overwrites_the_stored_one():
    stmt = alert_upsert({"campground_id": 1, "nps_alert_id": "a", "title": "new"})

    sql = str(stmt.compile(dialect=postgresql.dialect()))

    assert "ON CONFLICT (campground_id, nps_alert_id) DO UPDATE" in sql
    for column in ("title", "description", "category", "published_at", "fetched_at"):
        assert f"{column} = excluded.{column}" in sql


def test_a_failed_forecast_marks_its_campgrounds_stale(monkeypatch):
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE campgrounds (id INTEGER, noaa_grid_id TEXT, weather_stale BOOLEAN)"))
        conn.execute(text("INSERT INTO campgrounds VALUES (1, 'BAD', 0), (2, 'GOOD', 0)"))
    monkeypatch.setattr(noaa, "SessionLocal", sessionmaker(bind=engine))

    def fetch(_client, grid_id, _url):
        if grid_id == "BAD":
            raise RuntimeError("timeout")

    monkeypatch.setattr(noaa, "_fetch_one", fetch)

    assert noaa.fetch_grids.fn({"BAD": "u", "GOOD": "u"}, 2) == (1, 1)

    with engine.connect() as conn:
        rows = conn.execute(text("SELECT id, weather_stale FROM campgrounds ORDER BY id")).fetchall()
    assert [(i, bool(s)) for i, s in rows] == [(1, True), (2, False)]
