"""
One-time cleanup of stale rows left behind by the old append-only pipeline.

Removes:
  - raw rows that are not the newest per natural key (the pipeline now keeps one
    raw row per key, and deletes raw rows once they are transformed)
  - availability_snapshots and weather_forecasts rows dated before today

DRY RUN by default: prints row counts and table sizes and deletes nothing.

    python scripts/cleanup_stale_data.py            # dry run
    python scripts/cleanup_stale_data.py --apply    # delete (after reviewing the dry run)
    python scripts/cleanup_stale_data.py --apply --vacuum
        # also VACUUM FULL the raw tables so Postgres returns the space to the OS
        # (takes an exclusive lock on each table while it runs)
"""
import argparse
import sys
from pathlib import Path

# Allow running from the repo root without installing the package.
sys.path.insert(0, str(Path(__file__).parent.parent))

from sqlalchemy import text

from src.storage.database import engine

# raw table -> columns that identify one logical record
RAW_KEYS = {
    "raw_rec_facilities": ["facility_id"],
    "raw_rec_campsites": ["facility_id"],
    "raw_rec_availability": ["facility_id", "month"],
    "raw_nps_campgrounds": ["nps_id"],
    "raw_nps_alerts": ["park_code"],
    "raw_noaa_forecasts": ["grid_id"],
}

# served table -> predicate selecting rows that are in the past
PAST_DATE = {
    "availability_snapshots": "date < CURRENT_DATE",
    "weather_forecasts": "forecast_date < CURRENT_DATE",
}

SIZE_TABLES = [*RAW_KEYS, *PAST_DATE, "campgrounds", "campsites", "campground_alerts"]


def _older_dupes_sql(table: str, keys: list[str]) -> str:
    part = ", ".join(keys)
    return (
        f"SELECT id FROM (SELECT id, row_number() OVER ("
        f"PARTITION BY {part} ORDER BY fetched_at DESC, id DESC) AS rn FROM {table}) t WHERE rn > 1"
    )


def print_sizes(conn, title: str) -> None:
    print(f"\n{title}")
    total = conn.execute(text("SELECT pg_size_pretty(pg_database_size(current_database()))")).scalar()
    print(f"  database total: {total}")
    for table in SIZE_TABLES:
        size = conn.execute(text("SELECT pg_size_pretty(pg_total_relation_size(:t))"), {"t": table}).scalar()
        rows = conn.execute(text(f"SELECT count(*) FROM {table}")).scalar()
        print(f"  {table:28s} {rows:>10,} rows  {size:>10s}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="Delete the rows (default is a dry run)")
    parser.add_argument("--vacuum", action="store_true", help="With --apply, VACUUM FULL the raw tables afterwards")
    args = parser.parse_args()

    with engine.connect() as conn:
        print("MODE:", "APPLY (deleting)" if args.apply else "DRY RUN (nothing is deleted)")
        print_sizes(conn, "Before:")

        print("\nRows to delete:")
        plan: list[tuple[str, str, int]] = []
        for table, keys in RAW_KEYS.items():
            n = conn.execute(text(f"SELECT count(*) FROM ({_older_dupes_sql(table, keys)}) x")).scalar()
            plan.append((table, f"DELETE FROM {table} WHERE id IN ({_older_dupes_sql(table, keys)})", n))
            print(f"  {table:28s} {n:>10,}  older rows per ({', '.join(keys)})")
        for table, pred in PAST_DATE.items():
            n = conn.execute(text(f"SELECT count(*) FROM {table} WHERE {pred}")).scalar()
            plan.append((table, f"DELETE FROM {table} WHERE {pred}", n))
            print(f"  {table:28s} {n:>10,}  rows dated before today")

        if not args.apply:
            print("\nDry run only. Re-run with --apply to delete these rows.")
            return

        for table, sql, n in plan:
            if n:
                conn.execute(text(sql))
                conn.commit()
                print(f"deleted {n:,} from {table}")

        if args.vacuum:
            conn.commit()
            vac = conn.execution_options(isolation_level="AUTOCOMMIT")
            for table in [*RAW_KEYS, *PAST_DATE]:
                print(f"VACUUM FULL {table} ...")
                vac.execute(text(f"VACUUM FULL {table}"))

        print_sizes(conn, "After:")


if __name__ == "__main__":
    main()
