"""
Create the places table and load Southeast forest and park boundaries.

National forests come from the US Forest Service, parks (including the Blue
Ridge Parkway) from the National Park Service. Safe to re-run.

    python scripts/load_places.py
"""
import json
import os
import sys
from pathlib import Path

import httpx
from dotenv import load_dotenv
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[1]
ENVELOPE = "-95,24,-75,40.7"  # the Southeast
FS = "https://apps.fs.usda.gov/arcx/rest/services/EDW"
SOURCES = [
    ("national_forest", f"{FS}/EDW_ForestSystemBoundaries_01/MapServer/0/query", "forestname"),
    # Pisgah, Nantahala and others only exist as ranger districts.
    ("national_forest", f"{FS}/EDW_RangerDistricts_01/MapServer/0/query", "districtname"),
    (
        "national_park",
        "https://services1.arcgis.com/fBc8EJBxQRMcHlei/arcgis/rest/services/"
        "NPS_Land_Resources_Division_Boundary_and_Tract_Data_Service/FeatureServer/2/query",
        "UNIT_NAME",
    ),
]

def fetch(url: str, name_field: str) -> list[tuple[str, dict]]:
    params = {
        "where": "1=1", "outFields": name_field, "f": "geojson", "outSR": 4326,
        "geometry": ENVELOPE, "geometryType": "esriGeometryEnvelope", "inSR": 4326,
        "spatialRel": "esriSpatialRelIntersects",
        "maxAllowableOffset": 0.002,  # about 200 m, plenty for a mile-scale radius
        "geometryPrecision": 4,
    }
    response = httpx.get(url, params=params, timeout=120)
    response.raise_for_status()
    features = response.json().get("features", [])
    return [(f["properties"][name_field], f["geometry"]) for f in features if f.get("geometry")]


def main() -> int:
    load_dotenv()
    engine = create_engine(os.environ["DATABASE_URL"])
    rows = [
        {"name": name, "kind": kind, "geom": json.dumps(geom)}
        for kind, url, field in SOURCES
        for name, geom in fetch(url, field)
    ]
    if not rows:
        print("No features returned; nothing changed.")
        return 1
    migration = (ROOT / "src/storage/migrations/010_add_places.sql").read_text()
    with engine.begin() as conn:
        conn.exec_driver_sql(migration)
        conn.execute(text(
            "INSERT INTO places (name, kind, geom) VALUES "
            "(:name, :kind, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326))) "
            "ON CONFLICT (kind, name) DO UPDATE SET geom = EXCLUDED.geom"
        ), rows)
        for kind, count in conn.execute(text("SELECT kind, count(*) FROM places GROUP BY kind")):
            print(kind, count)
        print(conn.execute(text("SELECT pg_size_pretty(pg_total_relation_size('places'))")).scalar())
        for (name,) in conn.execute(text(
            "SELECT name FROM places WHERE name ILIKE ANY (ARRAY['%blue ridge%','%smoky%','%chattahoochee%','%pisgah%'])"
        )):
            print(" ", name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
