"""
Evaluate natural-language search against the labeled cases in
tests/eval/nl_search_cases.json.

By default the real POST /api/search/interpret route runs in-process (FastAPI
TestClient) and calls the real Anthropic API, so ANTHROPIC_API_KEY must be set
in the environment or in .env. Pass --url to hit a running server instead.

    python scripts/eval_nl_search.py
    python scripts/eval_nl_search.py --url http://localhost:8000
    python scripts/eval_nl_search.py --out docs/nl_eval_run.json

Cost is an estimate from token counts. Override the per-million-token prices
with NL_PRICE_IN_PER_MTOK and NL_PRICE_OUT_PER_MTOK.
"""
import argparse
import json
import os
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

CASES_PATH = ROOT / "tests" / "eval" / "nl_search_cases.json"
AMENITIES = ["has_electricity", "has_showers", "has_toilets", "has_drinking_water", "pets_allowed"]
TAG_FIELDS = ["wildlife_tags", "terrain_tags", "activity_tags"]

# Assumed prices in USD per million tokens. Change them if your model differs.
PRICE_IN = float(os.environ.get("NL_PRICE_IN_PER_MTOK", "1.0"))
PRICE_OUT = float(os.environ.get("NL_PRICE_OUT_PER_MTOK", "5.0"))


def percentile(values, pct):
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, round(pct / 100 * (len(ordered) - 1)))
    return ordered[index]


def expected_filters(case):
    exp = {k: False for k in AMENITIES}
    exp.update({k: [] for k in TAG_FIELDS})
    exp.update(case.get("filters", {}))
    return exp


def location_matches(expected, got):
    if expected is None:
        return got is None
    if got is None:
        return False
    e, g = expected.lower().strip(), got.lower().strip()
    return e == g or e in g or g in e


_VOCAB_DATA = json.loads((ROOT / "src" / "transform" / "keywords.json").read_text(encoding="utf-8"))
vocab = {
    "wildlife_tags": set(_VOCAB_DATA["wildlife"]),
    "terrain_tags": set(_VOCAB_DATA["landscape"]),
    "activity_tags": set(_VOCAB_DATA["activities"]),
}


def make_runner(url):
    """Return (call, telemetry). call(query) -> (status, json, seconds)."""
    telemetry = {"in": [], "out": [], "raw_invalid": 0, "raw_tags": 0}

    if url:
        import httpx

        def call(query):
            start = time.monotonic()
            res = httpx.post(url.rstrip("/") + "/api/search/interpret", json={"query": query}, timeout=30)
            body = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
            time.sleep(3.2)  # stay under the 20 per minute limit
            return res.status_code, body, time.monotonic() - start

        return call, telemetry

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from src.api.routes import search

    app = FastAPI()
    app.include_router(search.router, prefix="/api/search")
    test_client = TestClient(app)

    original_call = search._call_model
    original_validate = search.validate_output

    def counting_call(query):
        raw, tokens_in, tokens_out = original_call(query)
        telemetry["in"].append(tokens_in)
        telemetry["out"].append(tokens_out)
        return raw, tokens_in, tokens_out

    def counting_validate(raw):
        # Count tags the model returned that are outside the vocabulary, before validation.
        for field, allowed in search._ALLOWED.items():
            for tag in raw.get(field) or []:
                telemetry["raw_tags"] += 1
                if not isinstance(tag, str) or tag.strip().lower() not in allowed:
                    telemetry["raw_invalid"] += 1
        return original_validate(raw)

    search._call_model = counting_call
    search.validate_output = counting_validate

    def call(query):
        search.reset_limits()
        start = time.monotonic()
        res = test_client.post("/api/search/interpret", json={"query": query})
        return res.status_code, res.json(), time.monotonic() - start

    return call, telemetry


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", help="Base URL of a running API. Default runs the route in-process.")
    parser.add_argument("--out", help="Write per-case results as JSON to this path.")
    args = parser.parse_args()

    if not args.url and not os.environ.get("ANTHROPIC_API_KEY"):
        print("ANTHROPIC_API_KEY is not set (environment or .env). Nothing was run.", file=sys.stderr)
        return 2

    cases = json.loads(CASES_PATH.read_text(encoding="utf-8"))["cases"]
    call, telemetry = make_runner(args.url)

    results = []
    latencies = []
    prf = defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0})
    invalid_returned = 0
    errors = 0

    for case in cases:
        status, body, seconds = call(case["query"])
        row = {"id": case["id"], "category": case["category"], "query": case["query"], "status": status, "seconds": round(seconds, 2)}
        if status != 200:
            errors += 1
            row["error"] = body.get("detail", "no body")
            results.append(row)
            print(f"{case['id']:<40} ERROR {status}: {row['error']}")
            continue

        latencies.append(seconds)
        exp = expected_filters(case)
        got = body["filters"]

        for field in AMENITIES:
            e, g = bool(exp[field]), bool(got[field])
            prf[field]["tp"] += e and g
            prf[field]["fp"] += (not e) and g
            prf[field]["fn"] += e and (not g)
        for field in TAG_FIELDS:
            e, g = set(exp[field]), set(got[field])
            prf[field]["tp"] += len(e & g)
            prf[field]["fp"] += len(g - e)
            prf[field]["fn"] += len(e - g)

        invalid_returned += sum(1 for f in TAG_FIELDS for t in got[f] if t not in vocab[f])

        filters_ok = all(
            (bool(exp[f]) == bool(got[f])) for f in AMENITIES
        ) and all(set(exp[f]) == set(got[f]) for f in TAG_FIELDS)
        location_ok = location_matches(case["location_text"], body.get("location_text"))
        unsupported_ok = bool(body.get("unsupported")) == case["expect_unsupported"]
        clarification_ok = bool(body.get("clarification")) == case["expect_clarification"]

        row.update(
            filters_ok=filters_ok,
            location_ok=location_ok,
            unsupported_ok=unsupported_ok,
            clarification_ok=clarification_ok,
            full_match=filters_ok and location_ok and unsupported_ok and clarification_ok,
            got=body,
        )
        results.append(row)
        flags = "".join("." if row[k] else k[0].upper() for k in ("filters_ok", "location_ok", "unsupported_ok", "clarification_ok"))
        print(f"{case['id']:<40} {'PASS' if row['full_match'] else 'FAIL'} [{flags}] {seconds:.2f}s")

    scored = [r for r in results if "full_match" in r]
    n = len(scored)
    if n == 0:
        print("No successful responses.")
        return 1

    def rate(key):
        return sum(1 for r in scored if r[key]) / n

    print()
    print(f"Cases: {len(cases)}  answered: {n}  errors: {errors}")
    print(f"Filters exact match:      {rate('filters_ok'):.0%}")
    print(f"Location correct:         {rate('location_ok'):.0%}")
    print(f"Unsupported flagged right:{rate('unsupported_ok'):.0%}")
    print(f"Clarification right:      {rate('clarification_ok'):.0%}")
    print(f"Full exact match:         {rate('full_match'):.0%}")

    print("\nPer-field precision / recall (tp fp fn)")
    for field in AMENITIES + TAG_FIELDS:
        c = prf[field]
        p = c["tp"] / (c["tp"] + c["fp"]) if (c["tp"] + c["fp"]) else None
        r = c["tp"] / (c["tp"] + c["fn"]) if (c["tp"] + c["fn"]) else None
        fmt = lambda v: "n/a" if v is None else f"{v:.2f}"
        print(f"  {field:<20} P={fmt(p)} R={fmt(r)}  ({c['tp']} {c['fp']} {c['fn']})")

    print(f"\nInvalid tags in responses (after validation): {invalid_returned}")
    if not args.url:
        raw_tags, raw_bad = telemetry["raw_tags"], telemetry["raw_invalid"]
        print(f"Invalid tags returned by the model before validation: {raw_bad} of {raw_tags}")

    print(f"\nLatency p50 {percentile(latencies, 50):.2f}s  p95 {percentile(latencies, 95):.2f}s  mean {statistics.mean(latencies):.2f}s")
    if telemetry["in"]:
        tin, tout = statistics.mean(telemetry["in"]), statistics.mean(telemetry["out"])
        cost = (tin * PRICE_IN + tout * PRICE_OUT) / 1_000_000
        print(f"Tokens per query: {tin:.0f} in, {tout:.0f} out")
        print(f"Estimated cost per query: ${cost:.5f} (assumes ${PRICE_IN}/${PRICE_OUT} per million in/out tokens)")

    if args.out:
        Path(args.out).write_text(json.dumps(results, indent=2), encoding="utf-8")
        print(f"\nWrote {args.out}")

    return 0 if invalid_returned == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
