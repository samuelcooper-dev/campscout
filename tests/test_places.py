"""Tests for turning a named place into a search condition (no database or network)."""
from src.api import places


def test_state_name_filters_by_state_code():
    place, error = places.resolve(None, "North Carolina", "state", None)
    assert (place.state, error) == ("NC", None)


def test_unnamed_forest_searches_every_forest_at_the_default_distance():
    place, _ = places.resolve(None, None, "national_forest", None)
    assert (place.near_kind, place.radius_miles) == ("national_forest", 25)


def test_no_place_asked_for():
    assert places.resolve(None, None, None, None) == (None, None)


def test_place_outside_the_southeast_is_refused(monkeypatch):
    monkeypatch.setattr(places, "_geocode", lambda name: {"match": None, "found": True})
    place, error = places.resolve(None, "Denver", "city_or_town", None)
    assert place is None
    assert "outside the Southeast" in error


def test_city_uses_the_requested_distance(monkeypatch):
    match = {"display_name": "Atlanta, Fulton County, Georgia", "lat": "33.7", "lon": "-84.4"}
    monkeypatch.setattr(places, "_geocode", lambda name: {"match": match, "found": True})
    place, _ = places.resolve(None, "Atlanta", "city_or_town", 500)
    assert (place.label, place.lat, place.radius_miles) == ("Atlanta, Fulton County", 33.7, 200)
