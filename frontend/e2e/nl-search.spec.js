import { test, expect } from '@playwright/test'
import { mockNetwork } from './fixtures.js'

const PLACEHOLDER = 'Search a place, or describe what you want'

const INTERPRETED = {
  filters: {
    has_electricity: false,
    has_showers: true,
    has_toilets: false,
    has_drinking_water: false,
    pets_allowed: true,
    wildlife_tags: [],
    terrain_tags: ['lake'],
    activity_tags: [],
  },
  location_text: 'Asheville',
  place: { label: 'Asheville', state: null, near_place_ids: [], near_kind: null, lat: 35.5951, lon: -82.5515, radius_miles: 25 },
  place_error: null,
  unsupported: ['under $20 a night'],
  clarification: null,
}

async function setup(page, interpret) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  const interpretRequests = []
  // Registered after mockNetwork, so it takes precedence for this path.
  await page.route((url) => url.pathname === '/api/search/interpret', (route) => {
    interpretRequests.push(route.request().postDataJSON())
    return interpret(route)
  })
  const campgroundQueries = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname === '/api/campgrounds/map') campgroundQueries.push(url.searchParams)
  })
  await page.goto('/?region=southeast')
  await expect(page.getByPlaceholder(PLACEHOLDER)).toBeVisible()
  await expect(page.getByTestId('map-overlay')).toHaveCount(0)
  return { interpretRequests, campgroundQueries }
}

const ok = (body) => (route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

test('shows chips, lets you remove one, and applies the rest', async ({ page }) => {
  const { interpretRequests, campgroundQueries } = await setup(page, ok(INTERPRETED))

  await page.getByPlaceholder(PLACEHOLDER).fill('dog friendly with showers near a lake close to Asheville')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')

  const panel = page.getByRole('region', { name: 'Smart search' })
  await expect(panel.getByText('Interpreted as')).toBeVisible()
  for (const name of ['Showers', 'Pets allowed', 'Lake', 'Within 25 miles of Asheville']) {
    await expect(panel.getByRole('button', { name: `Remove ${name}` })).toBeVisible()
  }
  await expect(panel.getByText('Not applied')).toBeVisible()
  await expect(panel.getByText('under $20 a night')).toBeVisible()
  expect(interpretRequests).toEqual([{ query: 'dog friendly with showers near a lake close to Asheville' }])

  // Nothing is applied until the user says so.
  expect(campgroundQueries.some((q) => q.get('has_showers'))).toBe(false)

  await panel.getByRole('button', { name: 'Remove Pets allowed' }).click()
  await expect(panel.getByRole('button', { name: 'Remove Pets allowed' })).toHaveCount(0)

  campgroundQueries.length = 0
  await panel.getByRole('button', { name: 'Yes, show results' }).click()

  await expect(panel).toHaveCount(0)
  await expect.poll(() => campgroundQueries.some((q) => q.get('has_showers') === 'true' && q.get('terrain_tags') === 'lake')).toBe(true)
  // The removed chip was not applied.
  expect(campgroundQueries.some((q) => q.get('pets_allowed'))).toBe(false)

  // The place is sent as a distance filter across the whole region.
  await expect
    .poll(() => campgroundQueries.some((q) => q.get('near_lat') === '35.5951' && q.get('radius_miles') === '25'))
    .toBe(true)
  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible()
})

test('a removed place is not searched, and selected filters are kept', async ({ page }) => {
  const { campgroundQueries } = await setup(page, ok(INTERPRETED))
  await page.getByRole('button', { name: 'Electricity' }).click()

  await page.getByPlaceholder(PLACEHOLDER).fill('dog friendly near Asheville')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Smart search' })
  await panel.getByRole('button', { name: 'Remove Within 25 miles of Asheville' }).click()
  campgroundQueries.length = 0
  await panel.getByRole('button', { name: 'Yes, show results' }).click()

  await expect
    .poll(() => campgroundQueries.some((q) => q.get('has_electricity') === 'true' && q.get('has_showers') === 'true'))
    .toBe(true)
  expect(campgroundQueries.some((q) => q.get('near_lat'))).toBe(false)

  // Clearing the search keeps the filter chosen by hand.
  campgroundQueries.length = 0
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect
    .poll(() => campgroundQueries.some((q) => q.get('has_electricity') === 'true' && !q.get('has_showers')))
    .toBe(true)
})

test('a search with no matches says so and offers what to drop', async ({ page }) => {
  await setup(page, ok(INTERPRETED))
  await page.route((url) => url.pathname === '/api/campgrounds/map', (route) => {
    const q = new URL(route.request().url()).searchParams
    const items = q.get('terrain_tags')
      ? []
      : [1, 2, 3].map((id) => ({ id, name: `Camp ${id}`, lat: 35 + id / 10, lon: -83, terrain_tags: [], wildlife_tags: [], state_code: 'NC' }))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, total: items.length }) })
  })
  await page.getByPlaceholder(PLACEHOLDER).fill('near a lake')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')
  await page.getByRole('button', { name: 'Yes, show results' }).click()

  const results = page.getByRole('region', { name: 'Search results' })
  await expect(results.getByText('No campgrounds match all of these.')).toBeVisible()
  await expect(results.getByRole('button', { name: 'Remove Lake (3 found)' })).toBeVisible()
})

test('a request that maps to nothing shows the clarification and no Apply button', async ({ page }) => {
  await setup(page, ok({
    filters: { ...INTERPRETED.filters, has_showers: false, pets_allowed: false, terrain_tags: [] },
    location_text: null,
    place: null,
    unsupported: [],
    clarification: 'This is a campground search app. Describe what you want in a campsite.',
  }))
  await page.getByPlaceholder(PLACEHOLDER).fill('what is the weather in Paris')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')

  const panel = page.getByRole('region', { name: 'Smart search' })
  await expect(panel.getByText('This is a campground search app.')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Yes, show results' })).toHaveCount(0)
  await panel.getByRole('button', { name: "No, I'll retype" }).click()
  await expect(panel).toHaveCount(0)
  await expect(page.getByPlaceholder(PLACEHOLDER)).toBeFocused()
})

test('one word can be submitted, and a place outside the Southeast cannot be approved', async ({ page }) => {
  const error = '"Denver" is outside the Southeast. Search covers the Southeast only.'
  const { interpretRequests } = await setup(page, ok({ ...INTERPRETED, place: null, place_error: error }))
  await page.getByPlaceholder(PLACEHOLDER).fill('Denver')
  await page.getByRole('button', { name: 'Search', exact: true }).click()

  const panel = page.getByRole('region', { name: 'Smart search' })
  await expect(panel.getByRole('alert')).toHaveText(error)
  await expect(panel.getByRole('button', { name: 'Yes, show results' })).toHaveCount(0)
  expect(interpretRequests).toEqual([{ query: 'Denver' }])
})

test('the Search button stays on screen on a phone', async ({ page }) => {
  await setup(page, ok(INTERPRETED))
  await page.setViewportSize({ width: 390, height: 844 })
  const box = await page.getByRole('button', { name: 'Search', exact: true }).boundingBox()
  expect(box.x + box.width).toBeLessThanOrEqual(390)
})

test('filters can still be opened on a phone while results are showing', async ({ page }) => {
  await setup(page, ok(INTERPRETED))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByPlaceholder(PLACEHOLDER).fill('near Asheville')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')
  await page.getByRole('button', { name: 'Yes, show results' }).click()
  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible()

  // click() fails if another element covers the button.
  await page.getByRole('button', { name: 'Toggle filters' }).click({ timeout: 5000 })
  await page.getByRole('button', { name: 'Electricity' }).click({ timeout: 5000 })
})

test('switching search filters off in the sidebar zooms back out, then ends the search', async ({ page }) => {
  await setup(page, ok({ ...INTERPRETED, filters: { ...INTERPRETED.filters, has_showers: false, terrain_tags: [] } }))
  const view = () => page.evaluate(() => window.__campscoutMap.getZoom())
  await expect.poll(view).toBeGreaterThan(0)
  await page.waitForTimeout(1000)
  const start = await view()

  await page.getByPlaceholder(PLACEHOLDER).fill('pets near Asheville')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')
  await page.getByRole('button', { name: 'Yes, show results' }).click()
  await expect.poll(view, { timeout: 10_000 }).toBeGreaterThan(start + 0.25)

  await page.getByRole('button', { name: 'Turn off Within 25 miles of Asheville' }).click()
  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible()
  await page.getByRole('button', { name: 'Turn off Pets allowed' }).click()

  await expect(page.getByRole('region', { name: 'Search results' })).toHaveCount(0)
  await expect.poll(view, { timeout: 10_000 }).toBeCloseTo(start, 1)
})

for (const [status, detail] of [
  [503, 'Smart search is unavailable right now. Use the filters instead.'],
  [429, 'Too many searches. Wait a minute and try again.'],
]) {
  test(`shows the server message on a ${status} and place search still works`, async ({ page }) => {
    await setup(page, (route) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail }) })
    )
    const input = page.getByPlaceholder(PLACEHOLDER)
    await input.fill('dog friendly with showers near a lake')
    await input.press('Enter')

    const panel = page.getByRole('region', { name: 'Smart search' })
    await expect(panel.getByRole('alert')).toHaveText(detail)
    await panel.getByRole('button', { name: 'Close' }).click()

    await input.fill('Asheville')
    await page.getByText('Asheville, North Carolina, United States').click()
    await expect
      .poll(() => page.evaluate(() => Math.abs(window.__campscoutMap.getCenter().lat - 35.5951) < 0.5), { timeout: 10_000 })
      .toBe(true)
  })
}

test('shows a readable message when the API is unreachable', async ({ page }) => {
  await setup(page, (route) => route.abort('connectionrefused'))
  const input = page.getByPlaceholder(PLACEHOLDER)
  await input.fill('dog friendly with showers near a lake')
  await input.press('Enter')
  await expect(page.getByRole('alert')).toHaveText(/could not be reached/)
  await expect(page.getByPlaceholder(PLACEHOLDER)).toBeEnabled()
})
