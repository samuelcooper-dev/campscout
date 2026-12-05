import { test, expect } from '@playwright/test'
import { mockNetwork } from './fixtures.js'

// The API returns at most 200 campgrounds per request. The map has to keep
// asking until it has all of them, otherwise a region with more than 200
// campgrounds silently shows only the first page.

const TOTAL = 450
const PAGE_SIZE = 200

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

test('loads every page of campgrounds, not just the first 200', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)

  const offsets = []
  // Registered after mockNetwork, so it takes precedence for this path.
  await page.route((url) => url.pathname === '/api/campgrounds', (route) => {
    const params = new URL(route.request().url()).searchParams
    const offset = Number(params.get('offset') ?? 0)
    const limit = Number(params.get('limit') ?? PAGE_SIZE)
    offsets.push(offset)
    const items = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, i) => item(offset + i))
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items, total: TOTAL, limit, offset, data_as_of: '2026-12-01T06:00:00Z' }),
    })
  })

  await page.goto('/?region=southeast')

  await expect.poll(() => offsets.includes(400), { timeout: 10_000 }).toBe(true)
  expect([...new Set(offsets)].sort((a, b) => a - b)).toEqual([0, 200, 400])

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
})
