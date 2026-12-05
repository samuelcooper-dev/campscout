# Data freshness diagnosis (2026-12-05)

1. `gh run list`: 30 of the last 40 `daily-sync.yml` runs ended `cancelled` (timeout), the last success was 2026-10-18. The newest run (push, 12:39 UTC) was cancelled at the 30 minute limit.
2. Job log (southeast): Recreation.gov ingest finished in ~4 min. The transform then ran `campgrounds` (6 min), `nps_link`, `noaa_bootstrap` (3 min) and was still inside `transform_campsites` when it was killed at 13:09. `availability`, `weather` and `prune_stale` never ran.
3. Cause 1 (not in the brief): `transform_campsites` re-reads every raw campsite payload and runs one query per campsite plus one per campground. Every region job runs this full, unscoped transform, six times in parallel against one database.
4. Cause 2 (not in the brief): the log shows `Illegal header value` for both the NPS call (`b'***\n'`) and every NOAA call (`b'*** '`). The `NPS_API_KEY` and `NOAA_USER_AGENT` GitHub secrets contain trailing whitespace, so NPS and NOAA fail on every request. The code never strips them.
5. The per-campground NOAA loop from the brief was not the bottleneck in this run only because every call failed instantly. With valid headers it would be.
6. DB (read-only): `raw_rec_availability` newest 2026-12-05 12:41 (31,723 rows, ingest works); `raw_noaa_forecasts` newest 2026-08-20 (3,947 rows); `weather_forecasts` 0 rows; `availability_snapshots` newest `fetched_at` 2026-10-21 (1,205,590 rows, 291 MB).
7. `campgrounds.availability_fetched_at` max is today only because the cancelled run touched it; `campgrounds.updated_at` max (12:54 today) comes from `transform_campgrounds`, so it says nothing about weather or availability.
8. Table sizes: DB 1,828 MB; `raw_rec_facilities` 1,173 MB, `availability_snapshots` 291 MB, `raw_rec_campsites` 178 MB, `raw_rec_availability` 115 MB. Raw tables only grow.
9. Duplicate-per-key counts for raw tables were not collected (that query was interrupted); the cleanup script's dry run will report them.
10. Order of fixes follows the evidence: strip secrets in code, scope and speed up the transform, then the planned weather, availability, workflow and retention changes.
