// Deterministic API and network mocks for the e2e suite. Nothing here talks to
// the real backend, Nominatim, or a tile server.

export const SOUTHEAST = {
  id: 'southeast',
  name: 'Southeast',
  states: ['FL', 'GA', 'AL', 'MS', 'TN', 'NC', 'SC', 'VA', 'WV', 'KY', 'AR'],
  center_lat: 33.5,
  center_lon: -84.5,
  default_zoom: 6,
  bbox: { min_lon: -94.0, min_lat: 24.5, max_lon: -75.4, max_lat: 39.5 },
  campground_count: 3,
}

function campground(id, name, state, lat, lon) {
  return {
    id,
    rec_facility_id: String(250000 + id),
    name,
    state_code: state,
    region_id: 'southeast',
    location: { lat, lon },
    amenity_flags: 0,
    has_electricity: true,
    has_showers: false,
    has_toilets: true,
    has_drinking_water: true,
    pets_allowed: true,
    ada_accessible: false,
    wildlife_tags: ['deer'],
    terrain_tags: ['forest'],
    activity_tags: ['hiking'],
    weather_stale: false,
    photo_urls: [],
  }
}

export const CAMPGROUNDS = [
  campground(1, 'Atlanta Camp', 'GA', 33.75, -84.39),
  campground(2, 'Everglades Camp', 'FL', 25.4, -80.9),
  campground(3, 'Nashville Camp', 'TN', 36.16, -86.78),
]

// Places the mocked geocoder knows about.
const PLACES = {
  denver: { lat: '39.7392', lon: '-104.9903', display_name: 'Denver, Colorado, United States' },
  asheville: { lat: '35.5951', lon: '-82.5515', display_name: 'Asheville, North Carolina, United States' },
}

// 1x1 transparent PNG, served for every map tile.
const BLANK_TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
  'base64'
)

function json(route, body) {
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
}

// The GET /api/campgrounds/map body for a list of fixture campgrounds.
export function mapBody(campgrounds) {
  const items = campgrounds
    .filter((c) => c.location)
    .map(({ id, name, location, terrain_tags, wildlife_tags }) => ({
      id, name, lat: location.lat, lon: location.lon, terrain_tags, wildlife_tags,
    }))
    .sort((a, b) => a.id - b.id)
  return { items, total: items.length }
}

// A /api/status body for a sync that finished `hoursAgo` hours ago.
export function statusFor(hoursAgo) {
  return {
    last_sync_at: new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString(),
    age_hours: hoursAgo,
    stale: hoursAgo > 36,
    stale_after_hours: 36,
  }
}

export async function mockNetwork(page, { status = statusFor(3) } = {}) {
  await page.route(/\.tile\.(openstreetmap|opentopomap)\.org\//, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: BLANK_TILE })
  )

  await page.route('https://nominatim.openstreetmap.org/search*', (route) => {
    const q = (new URL(route.request().url()).searchParams.get('q') ?? '').toLowerCase()
    const hit = Object.entries(PLACES).find(([key]) => q.includes(key))
    return json(route, hit ? [hit[1]] : [])
  })

  // Match on the path prefix only: Vite also serves /src/api/client.js in dev.
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url())

    if (pathname === '/api/regions') return json(route, [SOUTHEAST])
    if (pathname === '/api/status') return json(route, status)

    if (pathname === '/api/campgrounds/map') return json(route, mapBody(CAMPGROUNDS))

    if (pathname === '/api/campgrounds') {
      return json(route, {
        items: CAMPGROUNDS,
        total: CAMPGROUNDS.length,
        limit: 200,
        offset: 0,
      })
    }

    const detail = pathname.match(/^\/api\/campgrounds\/(\d+)$/)
    if (detail) {
      const cg = CAMPGROUNDS.find((c) => c.id === Number(detail[1]))
      return json(route, {
        ...cg,
        description: 'A fixture campground used by the end-to-end tests.',
        photo_urls: [],
        phone: null,
        reservation_url: null,
        stay_limit: null,
      })
    }

    if (/\/weather$/.test(pathname)) {
      return json(route, [
        { forecast_date: '2026-12-05', is_daytime: true, temperature_f: 58, precip_pct: 10, wind_speed: '5 mph', wind_direction: 'N', short_forecast: 'Sunny' },
        { forecast_date: '2026-12-05', is_daytime: false, temperature_f: 41, precip_pct: 0, wind_speed: '3 mph', wind_direction: 'N', short_forecast: 'Clear' },
      ])
    }
    if (/\/alerts$/.test(pathname)) return json(route, [])

    return route.fulfill({ status: 404, body: 'not mocked' })
  })
}
