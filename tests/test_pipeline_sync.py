"""Availability sync: rate limiting, connection use, the queue and what gets written.

Uses a sqlite file and a fake HTTP transport; no real database or API.
"""
import os
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import QueuePool

os.environ.setdefault("DATABASE_URL", "postgresql://user:password@localhost:5432/campscout")

from src.flows import rec_gov  # noqa: E402
from src.ingestion import recreation_gov  # noqa: E402
from src.storage.models import AvailabilitySnapshot, Campground, Campsite, PipelineRun  # noqa: E402
from src.storage.raw_models import RawRecAvailability, RawRecCampsite  # noqa: E402
from src.transform import run as transform  # noqa: E402

TODAY = date.today()
OLD = datetime.now(timezone.utc) - timedelta(days=3)


@compiles(JSONB, "sqlite")
def _jsonb_on_sqlite(type_, compiler, **kw):
    return "JSON"


class Db:
    """A sqlite stand-in with the production pool limits, tracking checkouts per thread."""

    def __init__(self, path):
        self.engine = create_engine(
            f"sqlite:///{path}",
            poolclass=QueuePool,
            pool_size=3,
            max_overflow=2,
            pool_timeout=5,
            connect_args={"check_same_thread": False, "timeout": 30},
        )
        self.held = defaultdict(int)

        @event.listens_for(self.engine, "connect")
        def _geometry_stub(dbapi_conn, _record):
            dbapi_conn.create_function("AsEWKB", 1, lambda value: value)

        @event.listens_for(self.engine, "checkout")
        def _out(_dbapi, record, _proxy):
            record.info["thread"] = threading.get_ident()
            self.held[record.info["thread"]] += 1

        @event.listens_for(self.engine, "checkin")
        def _in(_dbapi, record):
            thread = record.info.pop("thread", None)
            if thread is not None:
                self.held[thread] -= 1

        columns = ", ".join(
            "id INTEGER PRIMARY KEY" if c.name == "id" else f"{c.name} TEXT" for c in Campground.__table__.columns
        )
        with self.engine.begin() as conn:
            conn.execute(text(f"CREATE TABLE campgrounds ({columns})"))
        for model in (Campsite, AvailabilitySnapshot, RawRecAvailability, RawRecCampsite, PipelineRun):
            model.__table__.create(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)

    def execute(self, sql, **params):
        with self.engine.begin() as conn:
            result = conn.execute(text(sql), params)
            return result.fetchall() if result.returns_rows else None

    def add_campground(self, cg_id, sites=("s1",), region="southeast", fetched_at=None):
        self.execute(
            "INSERT INTO campgrounds (id, rec_facility_id, name, region_id, availability_fetched_at) "
            "VALUES (:id, :fid, 'cg', :region, :t)",
            id=cg_id, fid=f"F{cg_id}", region=region,
            t=fetched_at.strftime("%Y-%m-%d %H:%M:%S.%f") if fetched_at else None,
        )
        with self.Session() as db:
            for name in sites:
                db.add(Campsite(rec_campsite_id=f"{cg_id}-{name}", campground_id=cg_id, name=name))
            db.commit()

    def add_snapshot(self, rec_site_id, day, status, fetched_at=OLD):
        with self.Session() as db:
            site_id = db.query(Campsite.id).filter(Campsite.rec_campsite_id == rec_site_id).scalar()
            db.add(AvailabilitySnapshot(campsite_id=site_id, date=day, status=status, fetched_at=fetched_at))
            db.commit()

    def snapshots(self):
        with self.Session() as db:
            rows = db.query(AvailabilitySnapshot).all()
            return {(r.campsite_id, r.date): (r.id, r.status, r.fetched_at) for r in rows}

    def fetched_at(self, cg_id):
        return self.execute("SELECT availability_fetched_at FROM campgrounds WHERE id = :i", i=cg_id)[0][0]


@pytest.fixture
def db(tmp_path, monkeypatch):
    database = Db(tmp_path / "test.db")
    monkeypatch.setattr(rec_gov, "SessionLocal", database.Session)
    monkeypatch.setattr(recreation_gov, "SessionLocal", database.Session)
    monkeypatch.setattr(transform, "pg_insert", sqlite_insert, raising=False)
    monkeypatch.setenv("RECREATION_GOV_API_KEY", "test-key")
    yield database
    database.engine.dispose()


@pytest.fixture(autouse=True)
def fast_clock(monkeypatch):
    """No real pauses between requests or on backoff."""
    real_sleep = time.sleep
    monkeypatch.setattr(recreation_gov.time, "sleep", lambda s: real_sleep(min(s, 0.001)))
    try:
        from src.ingestion import throttle
    except ImportError:
        return
    monkeypatch.setattr(recreation_gov, "limiter", throttle.RateLimiter(min_interval=0))


def fake_api(monkeypatch, handler):
    real_client = httpx.Client
    monkeypatch.setattr(
        rec_gov.httpx, "Client",
        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw),
    )


def month_of(request):
    return date.fromisoformat(request.url.params["start_date"][:10])


def availability(statuses_by_site):
    """Payload in the shape of the recreation.gov month endpoint."""
    return {
        "campsites": {
            site: {"availabilities": {f"{d.isoformat()}T00:00:00Z": s for d, s in days.items()}}
            for site, days in statuses_by_site.items()
        }
    }


def serve(statuses_by_site, failing_months=()):
    """Month endpoint returning only the dates that fall in the requested month."""
    def handler(request):
        month = month_of(request)
        if month in failing_months:
            return httpx.Response(500)
        return httpx.Response(200, json=availability({
            site: {d: s for d, s in days.items() if (d.year, d.month) == (month.year, month.month)}
            for site, days in statuses_by_site.items()
        }))
    return handler


def second_month():
    return recreation_gov._month_start(TODAY.year, TODAY.month + 1)


# ── What gets written ──────────────────────────────────────────────────────


def test_successful_fetch_writes_rows_marks_fresh_and_clears_raw(db, monkeypatch):
    db.add_campground(1)
    fake_api(monkeypatch, serve({"1-s1": {TODAY: "Available"}}))

    rec_gov.process_one_facility("F1", True)

    assert [status for _, status, _ in db.snapshots().values()] == ["Available"]
    assert db.fetched_at(1) is not None
    assert db.execute("SELECT count(*) FROM raw_rec_availability")[0][0] == 0


def test_date_that_becomes_not_reservable_no_longer_reads_available(db, monkeypatch):
    db.add_campground(1)
    db.add_snapshot("1-s1", TODAY, "Available")
    fake_api(monkeypatch, serve({"1-s1": {TODAY: "Not Reservable"}}))

    rec_gov.process_one_facility("F1", True)

    assert db.snapshots() == {}


def test_date_that_is_no_longer_listed_is_deleted(db, monkeypatch):
    db.add_campground(1)
    db.add_snapshot("1-s1", second_month(), "Available")
    fake_api(monkeypatch, serve({}))

    rec_gov.process_one_facility("F1", True)

    assert db.snapshots() == {}


def test_unchanged_rows_are_not_rewritten(db, monkeypatch):
    db.add_campground(1, sites=("s1", "s2"))
    db.add_snapshot("1-s1", TODAY, "Available")
    db.add_snapshot("1-s2", TODAY, "Available")
    before = db.snapshots()
    fake_api(monkeypatch, serve({"1-s1": {TODAY: "Available"}, "1-s2": {TODAY: "Reserved"}}))

    rec_gov.process_one_facility("F1", True)

    after = db.snapshots()
    unchanged, changed = sorted(before)
    assert after[unchanged] == before[unchanged]  # same id, status and fetched_at
    assert after[changed][1] == "Reserved" and after[changed][2] != before[changed][2]


def test_failed_month_is_not_marked_fresh_and_keeps_its_rows(db, monkeypatch):
    db.add_campground(1, fetched_at=OLD)
    db.add_snapshot("1-s1", second_month(), "Available")
    before = db.fetched_at(1)
    fake_api(monkeypatch, serve({"1-s1": {TODAY: "Reserved"}}, failing_months={second_month()}))

    with pytest.raises(Exception):
        rec_gov.process_one_facility("F1", True)

    assert db.fetched_at(1) == before
    statuses = sorted(status for _, status, _ in db.snapshots().values())
    assert statuses == ["Available", "Reserved"]  # good month applied, failed month untouched


def test_reprocessing_an_incomplete_fetch_does_not_mark_it_fresh(db):
    db.add_campground(1)
    with db.Session() as session:
        session.add(RawRecAvailability(
            facility_id="F1", month=date(TODAY.year, TODAY.month, 1),
            payload=availability({"1-s1": {TODAY: "Available"}}),
        ))
        session.commit()
        transform.transform_availability(session, region="southeast")

    assert len(db.snapshots()) == 1
    assert db.fetched_at(1) is None


# ── Connections ────────────────────────────────────────────────────────────


def test_no_connection_is_held_during_http_calls_with_six_workers_and_a_pool_of_five(db, monkeypatch):
    for i in range(1, 13):
        db.add_campground(i)
    held_during_http = []
    handler = serve({f"{i}-s1": {TODAY: "Available"} for i in range(1, 13)})

    def slow(request):
        held_during_http.append(db.held[threading.get_ident()])
        threading.Event().wait(0.02)
        return handler(request)

    fake_api(monkeypatch, slow)

    result = rec_gov.run_availability([f"F{i}" for i in range(1, 13)], workers=6, budget_seconds=60)

    assert result.failed == []
    assert len(held_during_http) == 36 and set(held_during_http) == {0}


def test_no_connection_is_held_while_campsites_are_fetched(db, monkeypatch):
    db.add_campground(1, sites=())
    held_during_http = []

    def handler(request):
        held_during_http.append(db.held[threading.get_ident()])
        return httpx.Response(200, json={"RECDATA": [{"CampsiteID": "c1"}],
                                         "METADATA": {"RESULTS": {"TOTAL_COUNT": 1}}})

    fake_api(monkeypatch, handler)

    rec_gov.process_one_facility("F1", campsites_only=True)

    assert held_during_http == [0]
    assert db.execute("SELECT count(*) FROM raw_rec_campsites")[0][0] == 1


def test_noaa_bootstrap_releases_the_connection_before_calling_noaa(monkeypatch):
    events = []

    class FakeSession:
        def execute(self, *a, **kw):
            events.append("query")
            return type("R", (), {"fetchall": lambda _: [(1, "cg", 34.0, -84.0)]})()

        def commit(self):
            events.append("commit")

        def query(self, *a):
            return self

        def filter(self, *a):
            return self

        def update(self, values, **kw):
            events.append("write")

    def fake_noaa(client, url):
        events.append("http")
        if "points" in url:
            return {"properties": {"gridId": "G", "gridX": 1, "gridY": 2, "forecast": "u"}}
        return {"properties": {}}

    monkeypatch.setattr(transform, "_noaa_get", fake_noaa)
    monkeypatch.setattr(transform, "store_forecast", lambda *a: events.append("commit"))
    monkeypatch.setattr(transform.time, "sleep", lambda s: None)

    transform.transform_noaa_bootstrap(FakeSession())

    assert events == ["query", "commit", "http", "http", "commit", "write", "commit"]


# ── Rate limiting ──────────────────────────────────────────────────────────


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


def test_a_429_delays_every_worker_and_slows_the_pace():
    from src.ingestion.throttle import RateLimiter

    clock = Clock()
    limiter = RateLimiter(min_interval=1.0, clock=clock, sleep=clock.sleep)
    limiter.acquire()
    limiter.penalize(30)

    limiter.acquire()  # a different worker's next request
    assert clock.now >= 30
    first = clock.now
    limiter.acquire()
    assert clock.now - first == pytest.approx(2.0)  # interval doubled


def test_retry_after_is_honoured_by_requests_on_other_threads():
    from src.ingestion.throttle import RateLimiter, get_json

    limiter = RateLimiter(min_interval=0)
    sent = []
    got_429 = threading.Event()

    def handler(request):
        sent.append((request.url.path, time.monotonic()))
        if request.url.path == "/a" and len(sent) == 1:
            got_429.set()
            return httpx.Response(429, headers={"Retry-After": "1"})
        return httpx.Response(200, json={})

    with httpx.Client(transport=httpx.MockTransport(handler), base_url="https://x.test") as client:
        first = threading.Thread(target=get_json, args=(client, "/a", limiter))
        first.start()
        assert got_429.wait(2)
        threading.Event().wait(0.05)
        get_json(client, "/b", limiter)
        first.join()

    started = sent[0][1]
    assert [path for path, _ in sent].count("/a") == 2
    assert all(at - started >= 0.95 for _, at in sent[1:])


# ── Queue ──────────────────────────────────────────────────────────────────


def test_campgrounds_without_campsites_are_never_queued(db):
    db.add_campground(1)
    db.add_campground(2, sites=())
    db.add_campground(3, fetched_at=OLD)
    db.add_campground(4, fetched_at=datetime.now(timezone.utc))
    db.add_campground(5, region="mountain")

    assert rec_gov.load_stale_facility_ids.fn("southeast") == ["F1", "F3"]
