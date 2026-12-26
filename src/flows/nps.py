"""
Prefect flow wrapping NPS ingestion.

Each of the two ingest functions becomes a @task with retries.
The flow mirrors the run() logic in src/ingestion/nps.py —
it does not duplicate any business logic.

Run standalone:
    python -m src.flows.nps
"""
import logging
import os

import httpx
from dotenv import load_dotenv
from prefect import flow, task

from ..ingestion import nps as nps_ingest
from ..ingestion.recreation_gov import DEFAULT_REGIONS, REGION_STATES
from ..ingestion.env import get_env
from ..storage.database import SessionLocal

load_dotenv()

log = logging.getLogger(__name__)


@task(name="nps-fetch-campgrounds", retries=2, retry_delay_seconds=30)
def fetch_campgrounds(states: list[str], limit: int | None) -> tuple[list[str], list[str]]:
    """Fetch NPS campgrounds; returns (deduplicated park codes, failed states)."""
    api_key = get_env("NPS_API_KEY")
    with (
        httpx.Client(headers={"X-Api-Key": api_key}, timeout=30) as client,
        SessionLocal() as db,
    ):
        return nps_ingest.ingest_campgrounds(client, db, states, limit)


@task(name="nps-fetch-alerts", retries=2, retry_delay_seconds=30)
def fetch_alerts(park_codes: list[str]) -> tuple[int, int]:
    """Fetch alerts for the given park codes."""
    api_key = get_env("NPS_API_KEY")
    with (
        httpx.Client(headers={"X-Api-Key": api_key}, timeout=30) as client,
        SessionLocal() as db,
    ):
        return nps_ingest.ingest_alerts(client, db, park_codes)


@flow(name="nps-ingest")
def nps_flow(
    regions: list[str] = DEFAULT_REGIONS,
    states: list[str] | None = None,
    limit: int | None = None,
) -> dict:
    """
    Ingest NPS campgrounds and alerts. Returns {source name: {"ok": n, "failed": n}}.

    Args:
        regions: region slugs to ingest (resolved to state lists)
        states: explicit state override (takes precedence over regions)
        limit: max campgrounds — useful for testing
    """
    if states is None:
        states = []
        for region in regions:
            states.extend(REGION_STATES.get(region, []))

    park_codes, failed_states = fetch_campgrounds(states, limit)
    ok, failed = fetch_alerts(park_codes)
    return {
        "nps_campgrounds": {"ok": len(states) - len(failed_states), "failed": len(failed_states)},
        "nps_alerts": {"ok": ok, "failed": failed},
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    nps_flow()
