# CLAUDE.md

Guidance for Claude Code when working in this repository. Read
`PROBLEM_STATEMENT.md` first — it defines *why* this exists and what's in/out
of scope. This file is about *how* to build it.

## Project summary

CampScout ingests campsite availability (Recreation.gov), campground
metadata/alerts (NPS), and weather (NOAA) for federal campgrounds in the
Southeast US, resolves them into one data model, extracts structured
wildlife/terrain tags from free-text descriptions, and serves it all through
a map-first search dashboard.

## Stack decisions (and why)

| Layer | Choice | Why |
|---|---|---|
| Orchestration | Prefect | Real scheduling, retries, and dependency graphs across 3 independent, differently-paced sources — not a cron script |
| Database | PostgreSQL + PostGIS | Nearest-station geospatial joins are core to this problem, not an afterthought |
| Backend | FastAPI | Matches existing skillset, async-friendly for polling multiple slow government APIs |
| Frontend | React + react-leaflet | Map-first dashboard; Leaflet + OSM tiles avoid a Mapbox API key/billing dependency |
| Text extraction | Rule-based (regex/keyword tagging) for v1 | Deterministic, no external API dependency for a scheduled pipeline; LLM-assisted extraction is a documented stretch goal, not a v1 dependency |

Do not swap these without discussing first — they were chosen deliberately,
not defaults.

## Repo structure

```
campscout/
├── src/
│   ├── ingestion/     # One module per source: recreation_gov.py, nps.py, noaa.py
│   ├── transform/     # Entity resolution, text extraction, unified model mapping
│   ├── storage/        # DB models, migrations, PostGIS helpers
│   ├── api/            # FastAPI app, routes, schemas
│   └── models/         # Shared pydantic models / domain types
├── tests/
├── docs/               # Data model notes, API gotchas discovered along the way
├── PROBLEM_STATEMENT.md
└── CLAUDE.md
```

## Data source gotchas (update this section as you learn more)

- **Recreation.gov API**: not built for bulk/regional queries — expect to
  iterate per-facility. Rate limits are real; back off aggressively rather
  than retry-hammering.
- **NPS API**: alerts are freeform text, not structured status codes — the
  transform layer must parse these, not assume a clean enum.
- **NOAA**: stations go offline; the pipeline must degrade gracefully (mark
  weather as stale/unavailable) rather than fail the whole run when one
  station doesn't respond.

## UI conventions

- **Always use the TypeUI MCP** before making any frontend UI/UX decisions.
  - Call `typeui_get_section_prompt` or `typeui_setup_workflow` before generating or editing UI components.
  - Read the installed fundamentals guardrail files in `.claude/skills/typeui-fundamentals/` before applying design changes.
  - TypeUI principles override personal defaults for spacing, hierarchy, typography, and component patterns.
- Terrain/landscape section is labelled **"Landscape"** (not "Terrain" or "Terrain & Features") everywhere in the UI.

## Working conventions

- Each ingestion module should be independently runnable and independently
  failable — one source failing must not block the others (this is the whole
  point of using Prefect instead of a linear script).
- Store raw API responses before transforming (a raw/staging layer), so
  reprocessing after a bug fix doesn't require re-hitting rate-limited APIs.
- New keyword/tag additions to the wildlife/terrain extraction go in
  `src/transform/` with the keyword list itself kept in a separate,
  easily-editable data file — not hardcoded inline.
- Prefer small, composable Prefect tasks over large monolithic ones.

## Development workflow

- Work from `TASKS.md`, one phase at a time, on the branch it names. Make small
  commits with plain messages that say what changed. Do not push or merge to
  `main` unless asked.
- Before calling a phase done, run from `frontend/`: `npm run lint`,
  `npm run build` and `npm run test:e2e`, and from the repo root
  `python -m pytest -q`. The e2e tests mock the API (`e2e/fixtures.js`), so
  they run without the backend; the dev server is started for you because the
  map handle `window.__campscoutMap` only exists in dev builds.
- Check UI changes in a real browser against the real API too (Playwright MCP):
  start uvicorn on 8000 and `npm run dev`. Mocked tests did not catch the map
  loading only the first 200 campgrounds, because the real API caps `limit` at
  200 and the mocks did not. When a real check finds a bug, add an e2e test
  that fails without the fix.
- Only report a check as passing if you ran it. If something could only be
  verified with mock data (the real DB has no weather forecast rows right now),
  say so.
- Natural-language search calls the Anthropic API. Keep `ANTHROPIC_API_KEY` in
  `.env` only and never print it. Re-run `scripts/eval_nl_search.py` after any
  change to the prompt, the tool schema or `keywords.json`, and record the
  result in `docs/NL_SEARCH.md`.
- Screenshots for the README live in `docs/screenshots/`. Retake them when the
  UI they show changes.

## Environment

Copy `.env.example` to `.env` and fill in:
- `RECREATION_GOV_API_KEY`
- `NPS_API_KEY`
- `DATABASE_URL` (Postgres w/ PostGIS extension enabled)

## Current status

The pipeline, API and dashboard are built and deployed.

- Ingestion for Recreation.gov, NPS and NOAA lives in `src/ingestion/`, with
  entity resolution and keyword tag extraction in `src/transform/`. Three
  scheduled GitHub Actions workflows run it: availability (Southeast, twice a
  day), conditions (weather and alerts, every 6 hours) and metadata (all six
  regions, weekly).
- The FastAPI service in `src/api/` serves regions, campgrounds (with filters),
  availability, weather and alerts.
- The React frontend in `frontend/` has a home screen with six region cards
  (only Southeast is enabled, see `frontend/src/config/demo.js`) and a
  map-first dashboard with filters and a campground detail panel.
- The search bar takes a place name or a plain-language description. Longer
  text goes to `POST /api/search/interpret` (`src/api/routes/search.py`), which
  returns filter chips the user confirms before they are applied. See
  `docs/NL_SEARCH.md`.
- Documentation of data quirks and pipeline fixes is in `docs/`.

See `PROBLEM_STATEMENT.md` for the original MVP scope and `Roadmap.md` for
planned work.
