import { test, expect } from '@playwright/test'
import { mockNetwork, mapBody } from './fixtures.js'

// The list endpoint returns at most 200 campgrounds per request, so the map uses
// GET /api/campgrounds/map, which returns a whole region at once.

const TOTAL = 450

function item(id) {
  const col = id % 25
  const row = Math.floor(id / 25)
  return {
    id,
    rec_facility_id: String(300000 + id),
    name: `Camp ${id}`,
    state_code: 'GA',
    region_id: 'southeast',
    location: { lat: 31 + row * 0.2, lon: -87 + col * 0.4 },
    amenity_flags: 0,
    has_electricity: true,
    has_showers: false,
    has_toilets: true,
    has_drinking_water: true,
    pets_allowed: true,
    ada_accessible: false,
    wildlife_tags: [],
    terrain_tags: [],
    activity_tags: [],
    weather_stale: false,
    photo_urls: [],
  }
}

test('shows every campground in a large region from one request', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)

  let requests = 0
  // Registered after mockNetwork, so it takes precedence for this path.
  await page.route((url) => url.pathname === '/api/campgrounds/map', (route) => {
    requests += 1
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mapBody(Array.from({ length: TOTAL }, (_, i) => item(i)))),
    })
  })

  await page.goto('/?region=southeast')

  // Clusters and single markers together account for all 450 campgrounds.
  await expect
    .poll(() => page.evaluate(() => {
      let n = 0
      for (const el of document.querySelectorAll('.leaflet-marker-icon')) {
        const text = el.innerText.trim()
        if (/^\d+$/.test(text)) n += Number(text)
        else if (el.classList.contains('campground-marker')) n += 1
      }
      return n
    }), { timeout: 10_000 })
    .toBe(TOTAL)
  expect(requests).toBe(1)
})
