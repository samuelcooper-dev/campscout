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
  for (const name of ['Showers', 'Pets allowed', 'Lake', 'Near Asheville']) {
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
  await panel.getByRole('button', { name: 'Apply' }).click()

  await expect(panel).toHaveCount(0)
  await expect.poll(() => campgroundQueries.some((q) => q.get('has_showers') === 'true' && q.get('terrain_tags') === 'lake')).toBe(true)
  // The removed chip was not applied.
  expect(campgroundQueries.some((q) => q.get('pets_allowed'))).toBe(false)

  // The location chip moved the map to Asheville (inside the Southeast).
  await expect
    .poll(() => page.evaluate(() => {
      const c = window.__campscoutMap.getCenter()
      return Math.abs(c.lat - 35.5951) < 0.5 && Math.abs(c.lng + 82.5515) < 0.5
    }), { timeout: 10_000 })
    .toBe(true)
})

test('a removed location chip does not move the map', async ({ page }) => {
  await setup(page, ok(INTERPRETED))
  const before = await page.evaluate(() => window.__campscoutMap.getCenter())

  await page.getByPlaceholder(PLACEHOLDER).fill('dog friendly with showers near a lake close to Asheville')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')
  const panel = page.getByRole('region', { name: 'Smart search' })
  await panel.getByRole('button', { name: 'Remove Near Asheville' }).click()
  await panel.getByRole('button', { name: 'Apply' }).click()
  await expect(panel).toHaveCount(0)

  await page.waitForTimeout(2000)
  const after = await page.evaluate(() => window.__campscoutMap.getCenter())
  expect(Math.abs(after.lat - before.lat)).toBeLessThan(0.05)
  expect(Math.abs(after.lng - before.lng)).toBeLessThan(0.05)
})

test('a request that maps to nothing shows the clarification and no Apply button', async ({ page }) => {
  await setup(page, ok({
    filters: { ...INTERPRETED.filters, has_showers: false, pets_allowed: false, terrain_tags: [] },
    location_text: null,
    unsupported: [],
    clarification: 'This is a campground search app. Describe what you want in a campsite.',
  }))
  await page.getByPlaceholder(PLACEHOLDER).fill('what is the weather in Paris')
  await page.getByPlaceholder(PLACEHOLDER).press('Enter')

  const panel = page.getByRole('region', { name: 'Smart search' })
  await expect(panel.getByText('This is a campground search app.')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Apply' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toHaveCount(0)
})

test('two words or fewer keep the place search and never call the interpreter', async ({ page }) => {
  const { interpretRequests } = await setup(page, ok(INTERPRETED))
  const input = page.getByPlaceholder(PLACEHOLDER)
  await input.fill('Asheville')
  await input.press('Enter')
  await page.getByText('Asheville, North Carolina, United States').click()
  await page.waitForTimeout(500)
  expect(interpretRequests).toEqual([])
  await expect(page.getByRole('region', { name: 'Smart search' })).toHaveCount(0)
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
