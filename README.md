# CampScout — Federal Campsite Search & Availability

Finding an open federal campsite shouldn't require five browser tabs, three government websites, and a weather app. CampScout pulls availability, weather, and campground details into one map-first dashboard. The Southeast data is refreshed by scheduled GitHub Actions workflows (see [Data freshness](#data-freshness)).

**[-> Try the live demo](https://campscout-delta.vercel.app)** — no sign-up required

> **Demo Mode:** The live demo opens the Southeast region only; the other five region cards on the home screen are disabled. The weekly metadata sync covers all 6 US regions (4,077 campgrounds), but availability and weather are only synced for the Southeast.

> **Note:** The API is hosted on Render's free tier, which spins down after inactivity. The first request after a period of dormancy may take 30–60 seconds while the server cold-starts. Subsequent requests are fast.

**Demo includes:** 658 Southeast campgrounds (629 with map coordinates) · Availability by date · 7-day weather forecasts (when the sync is running) · Wildlife/landscape/activity tags · Search by describing what you want

**Best campgrounds to explore in demo:**
- **Springfield** (GA) — Full photo gallery, amenities, and tags
- **Lake Rabun Beach Recreation Area** (GA) — Waterfront site with detailed descriptions
- **Cotton Hill** (GA) — Photo gallery and amenity tags

**Other regions:** Campground and campsite metadata for all 6 US regions (4,077 campgrounds, 64,000+ campsites) is synced weekly. The availability and weather jobs run for the Southeast only. Which regions can be opened is a configuration toggle — set `DEMO_MODE = false` in `frontend/src/config/demo.js` to enable all regions, but the other five will show metadata without fresh availability or weather until their availability and weather jobs are added.

---

[![CampScout map dashboard](docs/screenshots/map.png)](https://campscout-delta.vercel.app)

---

## The Problem

Recreation.gov tells you if a site is available. It doesn't tell you what wildlife lives there, whether there's shade, or what the weather looks like that weekend. NPS has the descriptions. NOAA has the weather. None of them talk to each other. Campers piece it all together manually every time.

## What CampScout Does

- **Availability** — Recreation.gov data synced by a scheduled workflow, per-campsite windows so you can see which sites are open on your dates. A label on the map shows when the last sync finished
- **7-day weather** — NOAA forecasts pulled per campground, cached and served without hitting the API on every request
- **Structured tags** — wildlife, landscape, and activity tags extracted from freeform NPS descriptions using keyword extraction, so you can actually filter by "bear country" or "waterfall"
- **Search in plain language** — type "dog friendly with showers near a lake close to Asheville" and the search bar turns it into filters you can review and edit before applying
- **Automated pipeline** — GitHub Actions runs three jobs on their own schedules and opens an issue if a run fails. The database keeps only current data: past dates and already-processed raw rows are deleted

---

## How It Works — From Region to Reservation

### 1. Pick a Region

The home screen shows one card per US region. In the demo only the Southeast card is enabled; the other five are disabled and cannot be opened by click or keyboard. With `DEMO_MODE = false` all six are clickable. Selecting a region opens the map locked to that region and loads all of its campgrounds, however many there are.

[![Home page with region cards](docs/screenshots/home.png)](https://campscout-delta.vercel.app)

### 2. Explore the Map

Campgrounds appear as clustered markers. Zooming in breaks clusters into individual sites — each marker shows a wildlife badge and terrain ring at a glance. The map is constrained to the selected region with a state-shape overlay that grays out everything outside it.

[![Map view with markers and region overlay](docs/screenshots/map.png)](https://campscout-delta.vercel.app)

### 3. Filter Campgrounds

The filter panel narrows by amenities (electricity, showers, drinking water, pet-friendly, ADA), wildlife tags, landscape type, and activities. Filters combine — electric sites near a waterfall that allow dogs is a single query, not three.

[![Map filtered to campgrounds with showers and electricity](docs/screenshots/map-filters.png)](https://campscout-delta.vercel.app)

### 4. Search in Plain Language

Type a request such as "pet friendly near the Blue Ridge Parkway" and press **Enter** or **Search**. The request goes to `POST /api/search/interpret`, which asks Claude to turn it into filters and a place. The app shows what it understood, and nothing changes until you choose **Yes, show results** (or **No, I'll retype**).

- **Places:** states, cities, national forests, national parks, the Blue Ridge Parkway and named lakes or rivers. Forests and parks are matched against their real outlines. The default distance is 25 miles.
- **Features:** "near a lake" or "in the mountains" uses the landscape tags, not a place lookup.
- **Combined with your filters:** the amenity filters and arrival and departure dates you have selected still apply.
- **Results:** a list and the map. If nothing matches, the app says which condition to drop.

Search covers the Southeast only. A place outside it is refused rather than ignored.

Forest and park outlines are loaded once with `python scripts/load_places.py`.

The model can only return amenities and tag names that exist in `src/transform/keywords.json`; anything else is dropped on the server. Method, eval results and known failures are in [docs/NL_SEARCH.md](docs/NL_SEARCH.md).

### 5. View Campground Details

Clicking a marker opens the detail panel with Overview, Weather and Availability tabs. Overview has the photo gallery, activities, landscape, wildlife emblems, amenity chips, NPS alerts and the description. Weather shows the 7-day forecast. First-come-first-serve campgrounds show a walk-in badge instead of a date picker — no misleading "no availability" messaging for sites that don't use the reservation system.

[![Detail panel with photos and tags](docs/screenshots/detail-panel.png)](https://campscout-delta.vercel.app)

### 6. Check Availability

Set arrival and departure dates in the filter panel. Dates do not filter the map, except for the results of a plain-language search. In the detail panel, the Availability tab lists the sites that are free on every night of the stay, with how many there are. The departure day is not a night.

[![Availability tab](docs/screenshots/availability.png)](https://campscout-delta.vercel.app)

---

## Stack

| Layer | Tech | Why |
|---|---|---|
| Orchestration | Prefect 2 | Per-source retries and failure isolation across 3 differently-paced APIs — not a cron script |
| Database | PostgreSQL + PostGIS (Neon) | Geospatial joins for NOAA station lookup are core, not an afterthought |
| Backend | FastAPI + SQLAlchemy + GeoAlchemy2 | Async-friendly for polling multiple slow government APIs |
| Frontend | React + react-leaflet | Map-first dashboard; OSM tiles avoid any Mapbox billing dependency |
| Scheduling | GitHub Actions | 2,000 free minutes/month — Southeast availability, weather and alerts jobs, weekly metadata job for all regions |
| Tag extraction | Rule-based regex/keyword | Deterministic, no LLM API dependency in a scheduled batch pipeline |
| Search interpretation | Anthropic API (Claude Haiku) | One call per submitted search; not part of the pipeline |
| Deployment | Render (API) + Vercel (frontend) | Both free tiers, auto-deploy on push |

---

## Architecture

```
Recreation.gov  ->  availability   (GitHub Actions, 06:00 and 14:00 UTC)
                    Southeast campgrounds that have campsites, stalest first,
                    until a time budget; the next run continues
NPS + NOAA      ->  conditions     (every 6 hours)
                    Southeast alerts and weather
Recreation.gov
 + NPS + NOAA   ->  metadata       (Sundays, 03:00 UTC)
                    campgrounds and campsites, all regions
        v
Ingestion layer (src/ingestion/)
  recreation_gov.py   per-facility polling; one rate limiter for all workers
                      that honours Retry-After and slows down on 429
  nps.py              campground metadata + freeform alert text
  noaa.py             Points API -> grid -> 7-day forecast endpoint,
                      one fetch per grid shared by every campground on it
        v
  Raw API responses written to staging tables before transform, one row per
  key, deleted once transformed. One source failing does not block the others.
  No database connection is held while an API call is in flight.
        v
Transform layer (src/transform/run.py)
  · NPS <-> Recreation.gov entity resolution
  · PostGIS ST_Distance: campground -> nearest NOAA grid point
  · Keyword extraction -> wildlife / landscape / activity tags
  · Amenity bit-packing: 6 booleans -> 1 INTEGER (amenity_flags)
  · Availability: applied per facility as it is fetched; only changed rows are
    written, dates no longer offered are deleted, past dates pruned
        v
PostgreSQL + PostGIS (Neon)
  regions              6 rows
  campgrounds          4,077   (amenity_flags, region_id, NOAA grid cache)
  campsites            64,000+ (reserve_type, site_type, amenity rollup)
  availability_snapshots  rolling 90-day upsert window — never bloats
  weather_forecasts    upsert per (campground, date, time-of-day)
  campground_alerts    NPS freeform alerts
  pipeline_runs        one row per job run (kind, status, counts, coverage)
        v
FastAPI (Render)
  GET /api/regions
  GET /api/status             (last successful availability run, age in hours)
  GET /api/campgrounds       (filter: region, amenities, tags, bbox; paged)
  GET /api/campgrounds/map   (every campground in a region, map fields only)
  GET /api/campgrounds/availability-window
  GET /api/campgrounds/{id}
  GET /api/campgrounds/{id}/availability
  GET /api/campgrounds/{id}/weather
  GET /api/campgrounds/{id}/alerts
  POST /api/search/interpret  (text -> filters, rate limited)
        v
React + react-leaflet (Vercel)
```

---

## Key Technical Decisions

**Why a rolling upsert window for availability instead of append-only?** Recreation.gov availability changes constantly — a site reserved today was available yesterday. An append-only table would require deduplication on every read and grow unbounded. Instead, the table holds one row per `(campsite_id, date)`: each fetch writes only the rows whose status changed (an upsert) and deletes dates that are no longer offered, including ones that became "Not Reservable". After each run, `DELETE FROM availability_snapshots WHERE date < CURRENT_DATE` prunes past rows. The table holds only today's and future dates, so it does not grow with the pipeline's age.

**Why bit-pack amenity flags into a single INTEGER?** Six boolean columns mean six separate index lookups for a filtered query. A single `amenity_flags INTEGER` with bitwise AND — `amenity_flags & 8 != 0` for electricity — is one index scan. It also makes adding new amenity types a schema-free change (a new bit position, not a new column).

**Why rule-based tag extraction instead of an LLM?** (The search bar does use an LLM, but once per user request, and its output is checked against the same keyword list.) The extraction runs inside a scheduled pipeline on a cron schedule. An LLM API call per campground description would add latency, cost, and an external failure mode to every pipeline run. The keyword list lives in `src/transform/keywords.json` — adding a new tag category is a data change, not a code change, and the output is deterministic and testable.

---

## Local Setup

```bash
# 1. Clone and configure
cp .env.example .env
# Fill in: DATABASE_URL, RECREATION_GOV_API_KEY, NPS_API_KEY, NOAA_USER_AGENT
# Optional: ANTHROPIC_API_KEY for plain-language search. Without it that
#   endpoint returns 503 and the rest of the app works normally.
# Optional: NL_SEARCH_MODEL, NL_SEARCH_DAILY_CAP

# 2. Apply migrations
psql $DATABASE_URL -f src/storage/migrations/004_add_regions.sql
psql $DATABASE_URL -f src/storage/migrations/005_amenity_flags.sql
psql $DATABASE_URL -f src/storage/migrations/006_availability_dedup.sql
psql $DATABASE_URL -f src/storage/migrations/007_add_reserve_type.sql
psql $DATABASE_URL -f src/storage/migrations/008_add_pipeline_runs.sql
psql $DATABASE_URL -f src/storage/migrations/009_drop_availability_campsite_date_index.sql

# 3. Run the pipeline
pip install -r requirements.txt
python -m src.flows.pipeline --job metadata                             # campgrounds and campsites, all regions
python -m src.flows.pipeline --job availability --region southeast
python -m src.flows.pipeline --job conditions --region southeast        # weather and alerts

# 4. Start the API
python -m uvicorn src.api.main:app --reload
# -> http://localhost:8000/api/regions

# 5. Start the frontend
cd frontend && npm install && npm run dev
# -> http://localhost:5173
```

---

## Data freshness

- **Availability** (`.github/workflows/availability-sync.yml`) — Southeast, at 06:00 and 14:00 UTC. It stops starting new campgrounds after 60 minutes (`AVAILABILITY_TIME_BUDGET_MIN`) and the next run continues with the stalest. Requests are paced at `RECGOV_REQUESTS_PER_SECOND` (0.5 in this workflow, default 2), and an availability request is tried up to 8 times when rate limited. A full run of 378 campgrounds took about 50 minutes on 2026-12-28, with no failures. A campground is marked fresh only when every month was fetched.
- **Weather and alerts** (`.github/workflows/conditions-sync.yml`) — Southeast, every 6 hours. Weather is fetched once per NOAA grid.
- **Weekly metadata** (`.github/workflows/weekly-metadata.yml`) — campgrounds, campsites, NPS data and tags for all 6 regions, Sundays at 03:00 UTC.
- **Run status** — each run is `success` with up to 5% of its items failed, `partial` above that, and `failed` above 50% or when nothing succeeded. Counts and coverage are stored in `pipeline_runs` and printed in the run summary.
- **Failure alert** — if a run fails or times out, the workflow opens a GitHub issue. A partial run shows a warning instead.
- **Only current data is kept** — past availability and weather rows are pruned, and raw API rows are deleted once transformed. `scripts/cleanup_stale_data.py` (dry run by default) removes what older runs left behind.
- **Last sync time** — the map shows "Data as of Xh ago", read from `GET /api/status`, which reports the last successful availability run from the `pipeline_runs` table. After 36 hours, or if no sync is recorded, it says "Data may be out of date".

To check the last sync:

```bash
curl https://<your-api-host>/api/status
gh run list --workflow=availability-sync.yml --limit 5
```

The scheduled jobs are set up but not yet confirmed by a successful scheduled run.

---

## Recent Updates (November 2026)

### Pipeline Rework (December 2026)
- **Cause of the stale data** — the daily sync was timing out in the transform step, so availability and weather never ran, and two GitHub secrets had trailing whitespace that made every NPS and NOAA call fail. See `docs/DATA_STALENESS_REPORT.md`
- **Changes** — Southeast-only daily job with a time budget, one NOAA fetch per grid, a scoped and batched transform, retention of current data only, and a failure alert issue
- **Not yet verified** — these changes are tested against mocks. No scheduled run has succeeded since the rework, so treat the scheduled refresh as unconfirmed until `/api/status` shows a recent sync

### Home Screen and Map
- **Simpler home screen** — A plain welcome and six region cards, with no horizontal scroll at 390px or 1440px; disabled regions are skipped by the keyboard
- **Map shows every campground** — The map used to load only the first 200 campgrounds of a region (225 of 658 in the Southeast). It now loads every page, and a Playwright test covers it
- **Plain-language search** — See "Search in Plain Language" above
- **Improved accessibility** — Better contrast ratios, 44px+ touch targets, WCAG AA compliance

### Error Handling
- Added React ErrorBoundary components throughout app
- User-friendly error messages with recovery actions
- Component-level resilience

---

## Future Features

See [ROADMAP.md](ROADMAP.md) for detailed plans. Highlights include:

**Phase 1 (Q1 2027):**
- Quick filter chips for common scenarios
- Voice search (mobile)

**Phase 2 (Q2 2027):**
- Multi-day trip planner with route visualization
- Campground comparison tool (side-by-side)
- Shareable trip links

**Phase 3 (Q3 2027):**
- Availability heatmap calendar
- Interactive weather graphs
- Enhanced data visualizations

**Phase 4+ (2027-2028):**
- AI-powered recommendations
- User accounts with saved favorites
- Availability alerts
- Mobile app
