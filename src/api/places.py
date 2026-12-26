"""
Turn the place a camper named into something the campground query can filter on.

States filter on state_code. Forests and parks use their real outlines from the
places table. Everything else (cities, lakes, mountains) is looked up with
Nominatim and must be inside the Southeast.
"""
import logging
import re

import httpx
from cachetools import TTLCache
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

log = logging.getLogger(__name__)

DEFAULT_RADIUS_MILES = 25
MIN_RADIUS_MILES, MAX_RADIUS_MILES = 1, 200

SE_STATES = {
    "alabama": "AL", "arkansas": "AR", "florida": "FL", "georgia": "GA", "kentucky": "KY",
    "mississippi": "MS", "north carolina": "NC", "south carolina": "SC", "tennessee": "TN",
    "virginia": "VA", "west virginia": "WV",
}
AREA_KINDS = {"national_forest": "a national forest", "national_park": "a national park"}

# Forests the Forest Service only publishes as ranger districts.
ALIASES = {
    "pisgah": ["pisgah", "grandfather", "appalachian"],
    "nantahala": ["nantahala", "cheoah", "tusquittee"],
}
_GENERIC_WORDS = {
    "the", "national", "forest", "forests", "park", "ranger", "district", "recreation",
    "area", "monument", "of", "in", "and",
}

_geocode_cache: TTLCache = TTLCache(maxsize=256, ttl=3600)


class Place(BaseModel):
    label: str
    state: str | None = None
    near_place_ids: list[int] = []
    near_kind: str | None = None
    lat: float | None = None
    lon: float | None = None
    radius_miles: float | None = None


def _words(name: str) -> set[str]:
    return set(re.findall(r"[a-z]+", name.lower())) - _GENERIC_WORDS


SHORTHAND = {"smokies": {"great", "smoky", "mountains"}, "smoky mountains": {"great", "smoky", "mountains"}}


def _match_areas(db: Session, name: str, kind: str | None = None) -> list[tuple[int, str]]:
    wanted = SHORTHAND.get(re.sub(r"^the ", "", name)) or _words(name)
    if not wanted:
        return []
    rows = db.execute(text("SELECT id, name, kind FROM places")).all()
    if kind:
        # The interpreter can label a parkway as a forest, so fall back to all kinds.
        found = _match_rows([r for r in rows if r.kind == kind], wanted)
        if found:
            return found
    return _match_rows(rows, wanted)


def _match_rows(rows, wanted: set[str]) -> list[tuple[int, str]]:
    if wanted <= ALIASES.keys():
        names = {w for key in wanted for w in ALIASES[key]}
        return [(r.id, r.name) for r in rows if _words(r.name) & names and "Ranger District" in r.name]
    exact = [(r.id, r.name) for r in rows if _words(r.name) == wanted]
    if exact:
        return exact
    # Shortened names: every word asked for is in the official name.
    return [(r.id, r.name) for r in rows if wanted <= _words(r.name)][:5]


def _geocode(name: str) -> dict | None:
    """First US match for a name, preferring one inside the Southeast."""
    key = name.lower()
    if key in _geocode_cache:
        return _geocode_cache[key]
    response = httpx.get(
        "https://nominatim.openstreetmap.org/search",
        params={"q": name, "format": "json", "limit": 5, "countrycodes": "us", "addressdetails": 1},
        headers={"User-Agent": "CampScout/1.0 (portfolio project)"},
        timeout=8,
    )
    response.raise_for_status()
    matches = response.json()
    inside = [m for m in matches if m.get("address", {}).get("state", "").lower() in SE_STATES]
    result = {"match": inside[0] if inside else None, "found": bool(matches)}
    _geocode_cache[key] = result
    return result


def resolve(db: Session, name: str | None, place_type: str | None,
            distance_miles: float | None) -> tuple[Place | None, str | None]:
    """Return (place, error). Both are None when no place was asked for."""
    radius = min(MAX_RADIUS_MILES, max(MIN_RADIUS_MILES, distance_miles or DEFAULT_RADIUS_MILES))

    if not name:
        if place_type in AREA_KINDS:
            return Place(label=AREA_KINDS[place_type], near_kind=place_type, radius_miles=radius), None
        return None, None

    plain = re.sub(r"^(the )?(state of )?", "", name.lower()).strip()
    if plain in SE_STATES and place_type != "city_or_town":
        return Place(label=plain.title(), state=SE_STATES[plain]), None

    if place_type in AREA_KINDS or plain in SHORTHAND or re.search(r"parkway|national|forest|park", plain):
        areas = _match_areas(db, plain, place_type if place_type in AREA_KINDS else None)
        if areas:
            label = areas[0][1] if len(areas) == 1 else name
            return Place(label=label, near_place_ids=[a[0] for a in areas], radius_miles=radius), None

    try:
        found = _geocode(name)
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("geocode failed: %s", type(exc).__name__)
        return None, f'We could not look up "{name}" right now. Try again in a moment.'
    match = found["match"]
    if not match:
        reason = "is outside the Southeast" if found["found"] else "was not found"
        return None, f'"{name}" {reason}. Search covers the Southeast only.'
    label = ", ".join(p.strip() for p in match["display_name"].split(",")[:2])
    return Place(label=label, lat=float(match["lat"]), lon=float(match["lon"]), radius_miles=radius), None
