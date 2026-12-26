const BASE = import.meta.env.VITE_API_BASE_URL ?? ''

async function get(path, params = {}) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== false && v !== '') {
      qs.set(k, v)
    }
  }
  const url = `${BASE}/api${path}${qs.toString() ? '?' + qs.toString() : ''}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`)
  return res.json()
}

export async function fetchRegions() {
  return get('/regions')
}

// { last_sync_at, age_hours, stale, stale_after_hours } for the "data as of" label
export async function fetchStatus() {
  return get('/status')
}

export async function fetchCampgrounds({
  bbox,
  state,
  region,
  has_electricity,
  has_showers,
  has_toilets,
  has_drinking_water,
  pets_allowed,
  wildlife_tags,
  terrain_tags,
  activity_tags,
  limit = 200,
  offset = 0,
  place,
  avail_start,
  avail_end,
} = {}) {
  return get('/campgrounds', {
    near_place_ids: place?.near_place_ids?.length ? place.near_place_ids.join(',') : undefined,
    near_kind: place?.near_kind,
    near_lat: place?.lat,
    near_lon: place?.lon,
    radius_miles: place?.radius_miles,
    avail_start,
    avail_end,
    bbox,
    state: place?.state ?? state,
    region,
    has_electricity: has_electricity || undefined,
    has_showers: has_showers || undefined,
    has_toilets: has_toilets || undefined,
    has_drinking_water: has_drinking_water || undefined,
    pets_allowed: pets_allowed || undefined,
    wildlife_tags: wildlife_tags?.length ? wildlife_tags.join(',') : undefined,
    terrain_tags: terrain_tags?.length ? terrain_tags.join(',') : undefined,
    activity_tags: activity_tags?.length ? activity_tags.join(',') : undefined,
    limit,
    offset,
  })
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
