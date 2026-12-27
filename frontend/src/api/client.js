const BASE = import.meta.env.VITE_API_BASE_URL ?? ''

async function get(path, params = {}, options = undefined) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== false && v !== '') {
      qs.set(k, v)
    }
  }
  const url = `${BASE}/api${path}${qs.toString() ? '?' + qs.toString() : ''}`
  const res = await fetch(url, options)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`)
  return res.json()
}

// Regions rarely change, so the home screen and the map share one request. A
// failed request is forgotten, so a retry asks again.
let regionsRequest = null
export function fetchRegions() {
  regionsRequest ??= get('/regions').catch((err) => {
    regionsRequest = null
    throw err
  })
  return regionsRequest
}

// { last_sync_at, age_hours, stale, stale_after_hours } for the "data as of" label
export async function fetchStatus() {
  return get('/status')
}

const AMENITY_FILTERS = ['has_electricity', 'has_showers', 'has_toilets', 'has_drinking_water', 'pets_allowed']
const TAG_FILTERS = ['wildlife_tags', 'terrain_tags', 'activity_tags']

// The query string for GET /api/campgrounds/map. Only the region and the
// filters the server applies: the map position does not change which
// campgrounds are shown, and dates only do for a confirmed search.
export function campgroundMapQuery(region, filters) {
  const qs = new URLSearchParams({ region })
  for (const key of AMENITY_FILTERS) if (filters[key]) qs.set(key, 'true')
  for (const key of TAG_FILTERS) if (filters[key]?.length) qs.set(key, filters[key].join(','))
  if (filters.search) addSearchParams(qs, filters)
  return qs.toString()
}

const pad = (n) => String(n).padStart(2, '0')
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function addSearchParams(qs, { search, availStart, availEnd }) {
  const place = search.place
  if (place?.state) qs.set('state', place.state)
  if (place?.near_place_ids?.length) qs.set('near_place_ids', place.near_place_ids.join(','))
  if (place?.near_kind) qs.set('near_kind', place.near_kind)
  if (place?.lat != null) {
    qs.set('near_lat', place.lat)
    qs.set('near_lon', place.lon)
  }
  if (place?.radius_miles) qs.set('radius_miles', place.radius_miles)
  if (availStart && availEnd) {
    qs.set('avail_start', isoDay(availStart))
    qs.set('avail_end', isoDay(availEnd))
  }
}

// Long enough for the server to start from cold, short enough to offer Retry.
const MAP_TIMEOUT_MS = 90_000
const mapRequests = new Map()
const primed = new Map()

// Starts the map request before the map code has loaded. The first caller of
// fetchCampgroundMap() with the same query gets this request's result.
export function primeCampgroundMap(query) {
  const request = fetchCampgroundMap(query)
  request.catch(() => {}) // reported by the caller that picks it up
  primed.set(query, request)
}

// Every matching campground for the map, in one request. Identical requests
// that are still in flight are shared.
export function fetchCampgroundMap(query) {
  const early = primed.get(query)
  if (early) {
    // Kept until the current task ends, for StrictMode's second effect run.
    queueMicrotask(() => primed.delete(query))
    return early
  }
  let request = mapRequests.get(query)
  if (!request) {
    // Ahead of the map tiles, which compete for a slow connection.
    const options = { signal: AbortSignal.timeout(MAP_TIMEOUT_MS), priority: 'high' }
    request = get(`/campgrounds/map?${query}`, {}, options)
      .then((body) => body.items)
      .finally(() => mapRequests.delete(query))
    mapRequests.set(query, request)
  }
  return request
}

export async function fetchCampgroundDetail(id) {
  return get(`/campgrounds/${id}`)
}

export async function fetchWeather(id, days = 7) {
  return get(`/campgrounds/${id}/weather`, { days })
}

export async function fetchAlerts(id) {
  return get(`/campgrounds/${id}/alerts`)
}

export async function fetchAvailability(id, start, end) {
  // Both dates required — caller must guard against null
  const fmt = (d) => d.toISOString().slice(0, 10)
  return get(`/campgrounds/${id}/availability`, { start: fmt(start), end: fmt(end) })
}

// Nominatim — called directly (not proxied). 600ms debounce enforced by caller.
export async function geocodeLocation(query) {
  const params = new URLSearchParams({
    q: query,
    format: 'json',
    limit: '5',
    countrycodes: 'us',
  })
  const res = await fetch(
    `https://nominatim.openstreetmap.org/search?${params}`,
    { headers: { 'User-Agent': 'CampScout/1.0 (portfolio project)' } }
  )
  if (!res.ok) throw new Error(`Nominatim ${res.status}`)
  return res.json() // [{ lat, lon, display_name }]
}

// Natural-language search. The server turns a plain-English request into the
// filters above. Errors carry a short message that is safe to show as-is.
export async function interpretSearch(query, signal) {
  let res
  try {
    res = await fetch(`${BASE}/api/search/interpret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal,
    })
  } catch (err) {
    if (err.name === 'AbortError') throw err
    throw new Error('Smart search could not be reached. The filters and place search still work.')
  }
  if (!res.ok) {
    let detail = null
    try {
      const body = await res.json()
      if (typeof body.detail === 'string') detail = body.detail
    } catch {
      // not JSON
    }
    if (res.status === 422) detail = 'Keep the request under 300 characters.'
    throw new Error(detail ?? 'Smart search is unavailable right now. Use the filters instead.')
  }
  return res.json()
}
