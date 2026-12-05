# CampScout — Federal Campsite Search & Availability

Finding an open federal campsite shouldn't require five browser tabs, three government websites, and a weather app. CampScout pulls availability, weather, and campground details into one map-first dashboard — updated automatically every day.

**[-> Try the live demo](https://campscout-delta.vercel.app)** — no sign-up required

> **Demo Mode:** The live demo opens the Southeast region only. The pipeline and API cover all 6 US regions (4,077 campgrounds), but the other five region cards on the home screen are disabled.

> **Note:** The API is hosted on Render's free tier, which spins down after inactivity. The first request after a period of dormancy may take 30–60 seconds while the server cold-starts. Subsequent requests are fast.

**Demo includes:** 658 Southeast campgrounds (629 with map coordinates) · Availability by date · 7-day weather forecasts · Wildlife/landscape/activity tags · Search by describing what you want

**Best campgrounds to explore in demo:**
- **Springfield** (GA) — Full photo gallery, amenities, and tags
- **Lake Rabun Beach Recreation Area** (GA) — Waterfront site with detailed descriptions
- **Cotton Hill** (GA) — Photo gallery and amenity tags

**Full production data:** The backend pipeline processes all 6 US regions (4,077 campgrounds, 64,000+ campsites) daily. Which regions can be opened is a configuration toggle — set `DEMO_MODE = false` in `frontend/src/config/demo.js` to enable all regions.

---

[![CampScout map dashboard](docs/screenshots/map.png)](https://campscout-delta.vercel.app)

---

## The Problem

Recreation.gov tells you if a site is available. It doesn't tell you what wildlife lives there, whether there's shade, or what the weather looks like that weekend. NPS has the descriptions. NOAA has the weather. None of them talk to each other. Campers piece it all together manually every time.

## What CampScout Does

- **Live availability** — Recreation.gov data refreshed daily, per-campsite windows so you can see exactly which sites are open on your dates
- **7-day weather** — NOAA forecasts pulled per campground, cached and served without hitting the API on every request
- **Structured tags** — wildlife, landscape, and activity tags extracted from freeform NPS descriptions using keyword extraction, so you can actually filter by "bear country" or "waterfall"
- **Search in plain language** — type "dog friendly with showers near a lake close to Asheville" and the search bar turns it into filters you can review and edit before applying
- **Automated pipeline** — GitHub Actions runs the full ETL on a schedule; the DB always reflects current availability without any manual intervention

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

The search bar does two jobs. A place name (two words or fewer) moves the map there. A longer description, such as "dog friendly with showers near a lake close to Asheville", is sent to `POST /api/search/interpret`, which asks Claude to map it onto the filters the app already has.

The result appears as chips under the search bar. Nothing is applied until you press **Apply**, and you can remove any chip first. Anything the app has no filter for, such as price, is listed under "Not applied" instead of being guessed. A request that is not about camping gets a short explanation and no Apply button. If the service is down or rate limited, the bar shows the server's message and place search keeps working.

[![Smart search chips](docs/screenshots/nl-search.png)](https://campscout-delta.vercel.app)

The model can only return amenities and tag names that exist in `src/transform/keywords.json`; anything else is dropped on the server. Method, eval results and known failures are in [docs/NL_SEARCH.md](docs/NL_SEARCH.md).

### 5. View Campground Details

Clicking a marker opens the detail panel with Overview, Weather and Availability tabs. Overview has the photo gallery, activities, landscape, wildlife emblems, amenity chips, NPS alerts and the description. Weather shows the 7-day forecast. First-come-first-serve campgrounds show a walk-in badge instead of a date picker — no misleading "no availability" messaging for sites that don't use the reservation system.

[![Detail panel with photos and tags](docs/screenshots/detail-panel.png)](https://campscout-delta.vercel.app)

### 6. Check Availability

Set arrival and departure dates in the filter panel. Campgrounds with no open sites for those dates drop off the map. In the detail panel, the Availability tab shows how many sites are open and a per-site breakdown with every available date in the window.

[![Availability tab](docs/screenshots/availability.png)](https://campscout-delta.vercel.app)

---

## Stack

| Layer | Tech | Why |
|---|---|---|
| Orchestration | Prefect 2 | Per-source retries and failure isolation across 3 differently-paced APIs — not a cron script |
| Database | PostgreSQL + PostGIS (Neon) | Geospatial joins for NOAA station lookup are core, not an afterthought |
| Backend | FastAPI + SQLAlchemy + GeoAlchemy2 | Async-friendly for polling multiple slow government APIs |
| Frontend | React + react-leaflet | Map-first dashboard; OSM tiles avoid any Mapbox billing dependency |
| Scheduling | GitHub Actions | 2,000 free minutes/month — daily weather + availability sync for all regions |
| Tag extraction | Rule-based regex/keyword | Deterministic, no LLM API dependency in a scheduled batch pipeline |
| Search interpretation | Anthropic API (Claude Haiku) | One call per search request, only for descriptions of three words or more; not part of the pipeline |
| Deployment | Render (API) + Vercel (frontend) | Both free tiers, auto-deploy on push |

---

## Architecture

```
Recreation.gov + NOAA ->  daily weather + availability sync  (GitHub Actions, 6 AM UTC)
                         All regions, cached and served via FastAPI
        v
Ingestion layer (src/ingestion/)
  recreation_gov.py   per-facility polling, exponential backoff on rate limits
  nps.py              campground metadata + freeform alert text
  noaa.py             Points API -> grid -> 7-day forecast endpoint
        v
  Raw API responses written to staging tables before transform.
  One source failing does not block the others.
        v
Transform layer (src/transform/run.py)
  · NPS <-> Recreation.gov entity resolution
  · PostGIS ST_Distance: campground -> nearest NOAA grid point
  · Keyword extraction -> wildlife / landscape / activity tags
  · Amenity bit-packing: 6 booleans -> 1 INTEGER (amenity_flags)
  · Upsert availability: ON CONFLICT DO UPDATE, past dates pruned
        v
PostgreSQL + PostGIS (Neon)
  regions              6 rows
  campgrounds          4,077   (amenity_flags, region_id, NOAA grid cache)
  campsites            64,000+ (reserve_type, site_type, amenity rollup)
  availability_snapshots  rolling 90-day upsert window — never bloats
  weather_forecasts    upsert per (campground, date, time-of-day)
  campground_alerts    NPS freeform alerts
        v
FastAPI (Render)
  GET /api/regions
  GET /api/campgrounds        (filter: region, amenities, tags, bbox, dates)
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

**Why a rolling upsert window for availability instead of append-only?** Recreation.gov availability changes constantly — a site reserved today was available yesterday. An append-only table would require deduplication on every read and grow unbounded. Instead, each sync does `INSERT ... ON CONFLICT (campsite_id, date) DO UPDATE SET status = excluded.status`. After each run, `DELETE FROM availability_snapshots WHERE date < CURRENT_DATE` prunes past rows. The table stays at exactly `num_campsites × 90` rows regardless of how long the pipeline has been running.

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

# 3. Run the pipeline (all regions)
pip install -r requirements.txt
python -m src.flows.pipeline

# 4. Start the API
python -m uvicorn src.api.main:app --reload
# -> http://localhost:8000/api/regions

# 5. Start the frontend
cd frontend && npm install && npm run dev
# -> http://localhost:5173
```

---

## Recent Updates (November 2026)

### Pipeline Optimization
- **Fixed 28-day data staleness issue** — Switched from sequential to parallel region processing using GitHub Actions matrix strategy
- **90-minute timeout eliminated** — Each region now runs in parallel (6 jobs simultaneously), completing in ~20 minutes total
- **Improved reliability** — Failed regions don't block others with `fail-fast: false`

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
