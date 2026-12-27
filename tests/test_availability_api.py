"""Availability, campground list, map endpoint and cache behaviour.

Availability runs real SQL against an in-memory SQLite database. The campground
list and map endpoints need PostGIS, so their queries are captured and compiled
for PostgreSQL instead of executed. No test touches the real database.
"""
import os
import threading
import time
from collections import namedtuple
from datetime import date, datetime, timedelta, timezone

import pytest
from cachetools import TTLCache
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Query, Session, sessionmaker
from sqlalchemy.pool import StaticPool

# Importing the app builds a (lazy) SQLAlchemy engine, which needs a URL.
os.environ.setdefault("DATABASE_URL", "postgresql://user:password@localhost:5432/campscout")

from src.api import main  # noqa: E402
from src.api.deps import get_db  # noqa: E402
from src.api.routes import alerts, availability, campgrounds, campsites, regions, weather  # noqa: E402

client = TestClient(main.app)

D = date.today() + timedelta(days=10)


def day(n):
    return D + timedelta(days=n)


def clear_caches():
    for cache in (availability._availability_cache, campgrounds._list_cache, campgrounds._detail_cache):
        cache.clear()
    for name in ("_map_cache", "_window_cache"):
        cache = getattr(campgrounds, name, None)
        if cache is not None:
            cache.clear()


@pytest.fixture(autouse=True)
def clean():
    clear_caches()
    yield
    main.app.dependency_overrides.clear()
    clear_caches()


# ── Availability (SQLite) ──────────────────────────────────────────────────


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE campgrounds (id INTEGER PRIMARY KEY, availability_fetched_at DATETIME)"))
        conn.execute(text(
            "CREATE TABLE campsites (id INTEGER PRIMARY KEY, rec_campsite_id TEXT, campground_id INTEGER,"
            " name TEXT, loop TEXT, site_type TEXT, reserve_type TEXT)"
        ))
        conn.execute(text(
            "CREATE TABLE availability_snapshots (id INTEGER PRIMARY KEY, campsite_id INTEGER, date DATE,"
            " status TEXT, fetched_at DATETIME, UNIQUE (campsite_id, date))"
        ))
        conn.execute(text("INSERT INTO campgrounds VALUES (1, :t)"), {"t": str(datetime.now(timezone.utc))[:26]})
    Session_ = sessionmaker(bind=engine)

    def override():
        session = Session_()
        try:
            yield session
        finally:
            session.close()

    main.app.dependency_overrides[get_db] = override
    return engine


def add_site(engine, site_id, name, statuses):
    """statuses: {night offset from D: status}"""
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO campsites VALUES (:id, :rec, 1, :name, 'Loop A', 'STANDARD', 'site_specific')"),
            {"id": site_id, "rec": str(1000 + site_id), "name": name},
        )
        for offset, status in statuses.items():
            conn.execute(
                text("INSERT INTO availability_snapshots (campsite_id, date, status, fetched_at)"
                     " VALUES (:s, :d, :st, :f)"),
                {"s": site_id, "d": day(offset).isoformat(), "st": status, "f": "2026-01-01 00:00:00.000000"},
            )


def get(start, end):
    res = client.get("/api/campgrounds/1/availability", params={"start": start, "end": end})
    assert res.status_code == 200, res.text
    return res.json()


def test_departure_day_is_not_a_night(db):
    add_site(db, 1, "001", {0: "Available", 1: "Available", 2: "Reserved"})
    body = get(day(0), day(2))
    assert body["available_site_count"] == 1
    assert body["sites"][0]["available_dates"] == [day(0).isoformat(), day(1).isoformat()]
    assert body["sites"][0]["total_dates"] == 2


def test_only_sites_free_every_night_are_listed_and_counted(db):
    add_site(db, 1, "001", {0: "Available", 1: "Available"})
    add_site(db, 2, "002", {0: "Available", 1: "Reserved"})
    add_site(db, 3, "003", {0: "Available"})  # no row for the second night
    add_site(db, 4, "004", {0: "Reserved", 1: "Reserved"})
    body = get(day(0), day(2))
    assert [s["name"] for s in body["sites"]] == ["001"]
    assert body["sites"][0]["loop"] == "Loop A"
    assert body["available_site_count"] == len(body["sites"]) == 1


def test_departure_must_be_after_arrival(db):
    res = client.get("/api/campgrounds/1/availability", params={"start": day(0), "end": day(0)})
    assert res.status_code == 400


def test_response_says_how_far_the_data_goes(db):
    add_site(db, 1, "001", {0: "Reserved", 5: "Available"})
    assert get(day(0), day(1))["synced_through"] == day(5).isoformat()


def test_synced_window_endpoint(db):
    add_site(db, 1, "001", {0: "Reserved", 7: "Available"})
    res = client.get("/api/campgrounds/availability-window")
    assert res.status_code == 200
    assert res.json() == {"last_date": day(7).isoformat()}


def test_synced_window_with_no_rows(db):
    assert client.get("/api/campgrounds/availability-window").json() == {"last_date": None}


# ── Campground list and map (compiled for PostgreSQL) ──────────────────────

MapRow = namedtuple("MapRow", "id name lat lon terrain_tags wildlife_tags state_code", defaults=[None])


@pytest.fixture
def queries(monkeypatch):
    captured = []
    rows = []

    def fake_all(self):
        captured.append(self.statement.compile(dialect=postgresql.dialect()))
        return list(rows)

    monkeypatch.setattr(Query, "all", fake_all)
    monkeypatch.setattr(Query, "count", lambda self: len(rows))
    main.app.dependency_overrides[get_db] = lambda: Session()
    captured_rows = type("Captured", (), {})()
    captured_rows.statements = captured
    captured_rows.rows = rows
    return captured_rows


def test_campground_list_is_ordered_by_id(queries):
    assert client.get("/api/campgrounds", params={"region": "southeast", "offset": 200}).status_code == 200
    assert "ORDER BY campgrounds.id" in str(queries.statements[-1])


def test_map_returns_the_contract_shape(queries):
    queries.rows.extend([
        MapRow(1, "X", 30.1, -84.9, ["lake"], None, "FL"),
        MapRow(2, "Y", 31.0, -85.0, None, ["deer"], None),
    ])
    res = client.get("/api/campgrounds/map", params={"region": "southeast"})
    assert res.status_code == 200, res.text
    assert res.json() == {
        "items": [
            {"id": 1, "name": "X", "lat": 30.1, "lon": -84.9, "terrain_tags": ["lake"], "wildlife_tags": [], "state_code": "FL"},
            {"id": 2, "name": "Y", "lat": 31.0, "lon": -85.0, "terrain_tags": [], "wildlife_tags": ["deer"], "state_code": None},
        ],
        "total": 2,
    }


def test_map_requires_a_region(queries):
    assert client.get("/api/campgrounds/map").status_code == 422


def test_map_applies_filters_orders_by_id_and_does_not_page(queries):
    res = client.get("/api/campgrounds/map", params={
        "region": "southeast", "has_showers": "true", "wildlife_tags": "deer",
        "terrain_tags": "lake", "activity_tags": "hiking", "bbox": "0,0,1,1",
    })
    assert res.status_code == 200
    stmt = queries.statements[-1]
    sql = str(stmt)
    assert "ORDER BY campgrounds.id" in sql
    assert "campgrounds.location IS NOT NULL" in sql
    assert "campgrounds.region_id =" in sql
    assert "campgrounds.amenity_flags &" in sql
    for column in ("wildlife_tags", "terrain_tags", "activity_tags"):
        assert f"campgrounds.{column} @>" in sql
    assert "LIMIT" not in sql
    assert "ST_Within" not in sql  # bbox is not a map parameter


# ── Thread safety ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("cache", [
    availability._availability_cache, campgrounds._list_cache, campgrounds._detail_cache,
    campsites._campsites_cache, weather._weather_cache, alerts._alerts_cache, regions._cache,
], ids=["availability", "list", "detail", "campsites", "weather", "alerts", "regions"])
def test_cache_is_never_touched_by_two_threads_at_once(cache, monkeypatch):
    """TTLCache is not thread safe, and sync routes run in a thread pool."""
    inside, peak = {}, [0]  # thread id -> call depth (eviction re-enters the cache)
    guard = threading.Lock()

    def slow(original):
        def wrapper(self, *args):
            me = threading.get_ident()
            with guard:
                inside[me] = inside.get(me, 0) + 1
                peak[0] = max(peak[0], len(inside))
            time.sleep(0.002)
            try:
                return original(self, *args)
            finally:
                with guard:
                    inside[me] -= 1
                    if not inside[me]:
                        del inside[me]
        return wrapper

    for name in ("__getitem__", "__setitem__"):
        monkeypatch.setattr(TTLCache, name, slow(getattr(TTLCache, name)))

    cache.clear()

    def work(n):
        for i in range(5):
            cache[(n, i)] = 1
            cache.get((n, i))

    threads = [threading.Thread(target=work, args=(n,)) for n in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    cache.clear()
    assert peak[0] == 1
