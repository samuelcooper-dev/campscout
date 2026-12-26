# CampScout: audit fixes (brief)

Source: `docs/AUDIT_RCA.md`. Integration branch: `pipeline-reliability` (from `origin/master`). Do not push, merge, deploy, trigger GitHub workflows, or write to or delete from the production database. Never print secret values.

## Decisions

- "Available" means one site is free every night of the stay. Departure day is not a night.
- Missing data is shown as "Unknown", not "Being processed".
- No keep-alive.
- Keep the stack. Keep the raw staging step.

## Rules for everyone

- Stay inside your own files. If you need a change elsewhere, report it instead.
- For each bug, write the test first and see it fail.
- Report a check as passing only if you ran it. Paste the command's result.
- Small commits with plain messages.
- E2e tests: set your own `E2E_PORT` so worktrees do not share a dev server.

## Map endpoint contract (B builds it, C uses it)

`GET /api/campgrounds/map` with `region` (required) and the same amenity and tag filters as `GET /api/campgrounds`. No paging, no `bbox`. Declared before `/{campground_id}`.

```json
{"items": [{"id": 1, "name": "X", "lat": 30.1, "lon": -84.9, "terrain_tags": [], "wildlife_tags": []}], "total": 1}
```

Ordered by id. Campgrounds without a location are left out.

## A. Pipeline

Files: `src/flows/`, `src/ingestion/`, `src/transform/`, `src/storage/`, `src/api/routes/status.py`, `.github/workflows/`, `scripts/`, new `tests/test_pipeline_*.py`, `tests/test_data_freshness.py`, `README.md`, `docs/OPTIMIZATIONS.md`.

Work: three jobs (availability twice a day; conditions = weather and alerts every 6 hours; metadata weekly), each with its own run kind, status and concurrency; queue only campgrounds with campsites; one rate limiter for all workers that honours `Retry-After` and slows on 429; no database connection held during HTTP calls; write only changed availability rows and delete dates no longer offered; count failures (`success` up to 5% failed, `partial` above, `failed` above 50% or nothing succeeded); a failed month is not marked fresh; app `INFO` logs visible with a run summary; record coverage in `pipeline_runs`; remove the view refresh and `keep-alive.yml`; add (do not run) a migration dropping `ix_availability_campsite_date`.

Checks:
- [ ] A forced fetch failure gives `partial` or `failed`, and a non-zero exit.
- [ ] A campground with no campsites is never queued.
- [ ] A 429 delays all workers, not just one.
- [ ] No session is checked out while an HTTP call runs, with 6 workers and a pool of 5.
- [ ] A date that changes to `Not Reservable` no longer reads `Available`.
- [ ] Unchanged rows are not rewritten.
- [ ] A failed month leaves `availability_fetched_at` unchanged.
- [ ] "Data as of" follows the availability job (and accepts old `daily` rows).
- [ ] Workflow YAML parses; `python -m pytest -q` passes.

## B. Availability and API

Files: `src/api/` except `routes/status.py`, `frontend/src/components/DetailPanel/`, `frontend/src/components/FilterPanel/`, `frontend/src/hooks/use{Availability,CampgroundDetail,Weather,Alerts}.js`, new `frontend/e2e/availability.spec.js`, new `tests/test_availability*.py`.

Work: real field names; only sites free every night; departure excluded; no date shift; date picker limited to synced dates and departure after arrival; error state distinct from "no sites"; "Unknown" wording; no stale data or tab state when switching campgrounds; `ORDER BY` on the campground list; thread-safe caches; the map endpoint.

Checks:
- [ ] Each listed site shows name, loop and dates, using the real response shape.
- [ ] The headline count equals the number of cards.
- [ ] A site free on only some nights is not counted.
- [ ] Dates are correct with the browser in America/New_York.
- [ ] A failed request shows an error, not "No sites available".
- [ ] A slow earlier response cannot replace a newer campground.
- [ ] Map endpoint tests pass; `npm run lint`, `build`, `test:e2e` and `pytest` pass.

## C. Loading speed and map

Files: `frontend/index.html`, `frontend/src/{main,App}.jsx`, `App.module.css`, `components/MapView/`, `components/HomePage/`, `context/`, `hooks/useCampgrounds.js`, `api/client.js`, `data/`, `frontend/public/`, `vite.config.js`, `vercel.json`, new `frontend/e2e/{loading,containment}.spec.js`, existing specs and `fixtures.js`.

Work: static splash in `index.html` (no inline script, the CSP forbids it); map overlay until markers are drawn, "Waking the server" after 4 s, error with Retry; one map request, none before the region fit; no refetch on pan or date change; prebuilt region outline; lazy loaded chunks; immutable asset caching; regions fetched once; memoised markers; view kept on the region; badges do not cover clusters; no overlaps with the detail panel open. Use TypeUI before UI decisions.

Checks:
- [ ] Splash is visible with JavaScript blocked.
- [ ] Opening a region makes exactly one campground request; panning makes none.
- [ ] Slow API shows "Waking the server"; a failed one shows Retry that works.
- [ ] After panning to every corner at several zooms, part of the region is still on screen (all viewports).
- [ ] The existing map tests still pass.
- [ ] No JS chunk over 500 KB.
- [ ] `npm run lint`, `build`, `test:e2e` pass.

## D. Integration (lead)

Checks:
- [ ] All three branches merged; lint, build, e2e and pytest pass on the result.
- [ ] Chrome DevTools against the real API: availability, corner pan, loading states, no console errors.
- [ ] Throttled phone trace (Slow 4G, 4x CPU) on a production build: markers under 4 s, or the measured number and why.
- [ ] Code review of the full diff, findings fixed.
- [ ] Cleanup dry run re-run and counts given to the owner. No delete without approval.

## Needs the owner (cannot be checked before release)

- [ ] Render deploys the branch and `/api/status` answers.
- [ ] A real scheduled run of each job: failure count and duration recorded.
- [ ] Cleanup and index migration approved and run.
