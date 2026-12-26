# CampScout audit: root causes and fix plan (2026-12-26)

No application code was changed. **Seen** means reproduced or measured. **Code** means found by reading, not yet reproduced.

## Checks run

| Check | Result |
|---|---|
| `npm run lint` | 1 warning (`AppContext.jsx:92`) |
| `npm run build` | passes; one 678 KB JS chunk (200 KB gzip) |
| `npm run test:e2e` | 58/58 pass (mocked API) |
| `python -m pytest -q` | 64 pass |
| Lighthouse, local, snapshot | accessibility 99, best practices 100 |

The tests pass while the bugs below exist. `e2e/fixtures.js` has nothing for availability, and the map tests assert "inside maxBounds", not "region still visible".

## P0: wrong or missing information

| # | Problem | Root cause | Evidence |
|---|---|---|---|
| 1 | Available sites show no name, loop or dates | `DetailPanelNew.jsx` reads `site_name`, `loop_name`, `dates`; the API sends `name`, `loop`, `available_dates` | Seen |
| 2 | "28 sites available" followed by 38 cards | The list is not filtered to sites with availability | Seen |
| 3 | The sync reports `success` while failing | `process_one_facility` catches every exception; NOAA and NPS also swallow theirs, so no flow ever fails | Seen: 2026-12-26 run, 185 facilities failed, status `success` |
| 4 | 139 facilities rate limited (710 backoff warnings) | 6 workers, no shared rate limiter, each sleeping on its own | Seen in that log |
| 5 | 46 facilities failed with `QueuePool limit` | 6 workers, pool of 5 (`pool_size=3, max_overflow=2`); each holds its connection through HTTP calls and backoff sleeps | Seen in that log; mechanism from code |
| 6 | Production API is out of date; "data as of" badge missing | `/api/status` returns 404 on Render although `master` has it. Why Render did not deploy is unknown (needs the dashboard) | Seen |
| 7 | A date can stay "Available" after it stops being so | The transform skips `Not Reservable` rows instead of overwriting or deleting the old row | Code. 299 `Available` rows are over 3 days old; not proven to be from this |
| 8 | A failed month is marked fresh | Non-404 HTTP errors are logged, then `availability_fetched_at` is still set | Code |
| 9 | Departure day counts as a night; one free night counts as "available" | Inclusive `end`; any date in range qualifies | Seen (Dec 29 to 31 returns 3 dates) |
| 10 | Dates read one day early in US time zones once #1 is fixed | `new Date('YYYY-MM-DD')` parses as UTC | Code |
| 11 | Dates beyond the synced window, or a failed request, show "No sites available" | No `maxDate`, no error state | Code |

## Map containment

**Seen:** at zoom 8 you can pan to open Gulf with no part of the region on screen.

**Root cause:** `maxBounds` is a rectangle (database bbox with 1.5 degrees padding, merged with the outline, plus 3%). The region is irregular, so large parts of that rectangle are masked emptiness. Leaflet cannot lock to a polygon by itself.

Related, seen: on a phone the region fills a small band of a mostly masked screen; the 30 hardcoded NF/NP/NR badges cover clusters; with the detail panel open at 1300px the map shrinks to 242px and the legend and freshness badge cover the attribution.

**Fix:** tighten the bounds to the outline with small padding, and after each `moveend` pull the view back if its centre is far from the outline. Test: pan to all four corners at several zooms and assert that the outline intersects the view.

## Load time

Production, emulated phone (Slow 4G, 4x CPU):

| Moment | Time |
|---|---|
| First paint (blank until then) | 3.5 s |
| Map container | 3.5 s |
| First campground request | 5.1 s |
| Markers visible | 9.7 s |

On an unthrottled desktop LCP is 0.58 s and the warm API answers in 0.1 to 0.5 s, so the cost is in the client's request pattern.

| Cause | Fix |
|---|---|
| Nothing in `index.html`; blank until JS runs | Inline splash screen |
| Campgrounds fetched in 4 sequential pages (about 3.8 s) | One lightweight map endpoint: id, name, lat, lon, tag icons |
| A request with pre-fit bounds is made and thrown away, plus a 400 ms debounce | Fetch by region only, immediately; drop `bbox` from the dashboard |
| Every pan or date change refetches all campgrounds | Depend only on the server filters and region |
| `us-states.geojson` is 446 KB over the wire, then dissolved in the browser (1 s long task seen at the same stage) | Build the region outline at build time; remove Turf |
| 12 tiles requested at zoom 7, then aborted | Start the map at the region's centre and zoom |
| One JS chunk | Lazy load the dashboard, date picker, detail panel |
| Hashed assets sent with `max-age=0` | `immutable` cache header in `vercel.json` |
| `/api/regions` fetched by two components | Fetch once and share |
| Every marker icon rebuilt on each render (code) | Memoise markers |
| Render may sleep when idle (not measured) | Decided 2026-12-26: no keep-alive. Delete `keep-alive.yml`; the loader shows "Waking the server" on a slow first request |

**Loading screen:** (1) static splash in `index.html`; (2) a map overlay until markers are drawn; (3) after about 4 s, "Waking the server"; (4) an error with Retry. Design goes through TypeUI first, per `CLAUDE.md`.

## Data pipeline

Latest run, 39 minutes: availability about 30 (stopped by its budget), NOAA 3, transform 5.5 (availability 4.7), NPS under 1.

| Finding | Improvement |
|---|---|
| No honest run status | Return counts from each step; `partial` or `failed` above a failure threshold; store counts in `pipeline_runs` |
| App `INFO` logs do not appear in Actions, so successes are not visible | Configure logging for the app loggers; print a run summary |
| Rate limiting and pool exhaustion (#4, #5) | One shared token bucket; honour `Retry-After`; release the DB session before HTTP calls |
| Two sequential commits and a 0.5 s sleep per facility-month | One transaction per facility |
| Raw JSON goes to Postgres, is read back, then deleted | Keep it (reprocessing rule), but transform in batches per facility and replace each facility-month atomically. This also fixes #7 |
| Database 1.8 GB, about 1.4 GB in raw tables | Run `scripts/cleanup_stale_data.py` (needs your approval) |
| 213 MB of indexes on availability; `ix_availability_campsite_date` (61 MB) has 0 scans and duplicates the unique key | Drop it; review `ix_availability_date_status` (24 MB) |
| Materialized view refresh fails every run; the view does not exist and nothing reads it | Delete the refresh step and migration 002 |
| No data checks | After each run assert row counts, share of campgrounds fetched in 24 h, no past dates |
| Migrations are hand-run SQL | Track applied migrations |
| Stale weather is never flagged (`weather_stale` is only ever set false in the daily flow); 30 SE campgrounds have none | Set it on failure; report coverage |
| 06:00 and 14:00 runs start hours late | Expected GitHub cron delay; do not rely on exact times |
| Prefect runs an ephemeral server and logs event errors | Keep it for now. Changing the stack is your call |

## Data quality and smaller issues

| Problem | Detail |
|---|---|
| Amenity filters hide almost everything | Southeast, of 658: toilets 26, showers 13, water 26. Only 27 are linked to NPS, the source for these |
| "Being processed" is misleading | It means "no data". 479 campgrounds have no wildlife tags |
| Alerts never update once stored (code) | `on_conflict_do_nothing` |
| Campground list has no `ORDER BY` (code) | Pages can skip or repeat rows. All 658 were unique today |
| Stale data when switching campgrounds (code) | Hooks have no abort; the active tab and photo index carry over |
| Place search calls Nominatim as you type (code) | Its usage policy forbids autocomplete; results are not limited to the region and can arrive out of order |
| TTL caches are not thread safe (code) | Add a lock |
| Docs drift | `OPTIMIZATIONS.md` still describes a keep-alive; remove that section with the workflow |
| Small | No `<main>` landmark, meta description or `robots.txt`; search dropdown has no keyboard navigation |

## Plan

Each phase is its own branch from `origin/master` (local `master` is 11 commits behind), with a failing test first.

| Phase | Work | Done when |
|---|---|---|
| 1. Truthful data | #1, #2, #9, #10, #11; #3, #8 | New Playwright availability spec uses the real response shape; a forced fetch failure yields `partial` |
| 2. Pipeline reliability | #4, #5, #7, logging, data checks, remove view refresh | A real run shows zero pool errors and a measured failure count |
| 3. Map and loading | Containment, loading screen, load fixes | Corner-pan test passes; markers under 4 s on the same throttled profile |
| 4. Cost and cleanup | Raw cleanup, indexes, smaller issues | Database size and coverage recorded |

Tools: Playwright e2e for regressions, Chrome DevTools MCP for before and after traces on the real API, TypeUI for the loading screen.

## Needed from you

1. Check the Render dashboard: which branch it deploys and whether auto-deploy is on. Then redeploy.
2. Approve the cleanup counts before any delete.
3. Availability meaning: should "available" require every night of the stay? Recommended: yes.
4. Amenities: show "Unknown" and label the filters "confirmed only" (recommended), or derive more from Recreation.gov attributes.

## Not checked

Smart search against the live model, Render cold-start time, a full screen reader pass, other five regions in the UI.
