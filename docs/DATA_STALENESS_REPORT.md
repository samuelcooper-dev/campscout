# Data Staleness Report

**Investigated:** 2026-12-05. Evidence is in `docs/DATA_FRESHNESS_DIAGNOSIS.md`.

## Symptom

Availability and weather in the app were weeks old. `availability_snapshots` stopped at 2026-10-21 and `weather_forecasts` had 0 rows. The "data as of" label still looked recent.

## Real cause

1. **The daily sync timed out.** 30 of the last 40 `daily-sync.yml` runs were cancelled at the job timeout. The last success was 2026-10-18. Each region job ran the full, unscoped transform. `transform_campsites` re-read every raw campsite payload and ran one query per campsite, so the transform never finished. Availability, weather and prune run after it, so they never ran.
2. **Two secrets had trailing whitespace.** `NPS_API_KEY` and `NOAA_USER_AGENT` produced `Illegal header value` on every NPS and NOAA call, so no weather was ever fetched.
3. **The label was misleading.** It read `max(campgrounds.updated_at)`, which the metadata transform touches even when availability and weather are not refreshed.

Neither of the first two causes was in the original brief. The suspected per-campground NOAA loop was not the bottleneck in the logs only because every call failed immediately.

## What changed

| Area | Change |
|---|---|
| Workflows | `daily-sync.yml` runs the Southeast only, in one job with a 45 minute timeout, at 06:00 and 14:00 UTC, one run at a time, no push trigger. A failed run opens a GitHub issue. `weekly-metadata.yml` (Sunday 03:00 UTC) syncs metadata for all regions. `keep-alive.yml` now fails visibly. |
| Secrets | `src/ingestion/env.py` strips whitespace from env values. The secrets themselves should still be re-pasted. |
| Weather | One fetch per NOAA grid instead of per campground (campgrounds on the same grid share it), grids fetched in the last 6 hours are skipped, and a bounded pool is used (`NOAA_WORKERS`, default 6). |
| Availability | Facility IDs come from `campgrounds` for the region, stalest first (never-fetched first), 12 hour skip kept, bounded pool (`AVAILABILITY_WORKERS`, default 6). It stops starting new facilities after `AVAILABILITY_TIME_BUDGET_MIN` (default 30) and exits successfully. The next run continues with the stalest. |
| Transform | Runs once per daily job, limited to the region and to raw rows newer than the last successful run, with batched queries. |
| Retention | Raw writes replace the older row for the same key in one transaction. Raw rows are deleted once transformed. The daily prune covers past availability and weather rows. `scripts/cleanup_stale_data.py` removes what the old pipeline left behind. |
| Freshness | `pipeline_runs` records each run. `GET /api/status` returns the last successful daily sync and its age. The badge shows it, and shows "Data may be out of date" after 36 hours or when no sync is recorded. |

## Measured times

**None yet.** The timing run needs the live database, the Recreation.gov and NOAA APIs and their secrets, so it has not been run. Do not read the numbers below as measurements.

- Bounded by configuration: availability stops starting new work after 30 minutes, and the job is killed at 45.
- Not measured: ingest, weather and transform time. The transform is the part that used to time out, and it is now scoped and batched.

Fill this in from the first real runs (`gh run list --workflow=daily-sync.yml`).

## Cleanup dry run (2026-12-05, nothing deleted)

Database size 1,828 MB.

| Table | Rows now | Rows the cleanup would delete |
|---|---|---|
| raw_rec_facilities (1,173 MB) | 321,215 | 317,130 |
| raw_rec_campsites (178 MB) | 8,903 | 6,770 |
| raw_rec_availability (115 MB) | 31,723 | 23,905 |
| raw_nps_campgrounds | 823 | 181 |
| raw_nps_alerts | 108 | 1 |
| raw_noaa_forecasts | 3,947 | 663 |
| availability_snapshots (291 MB) | 1,205,590 | 1,103,503 (past dates) |
| weather_forecasts | 0 | 0 |

## Status

The code and workflow changes are made and tested against mocks. **A real scheduled run has not yet succeeded**, so the fix is not verified end to end. Check `GET /api/status` after the first scheduled run.
