import { test, expect } from '@playwright/test'
import { mockNetwork, mapBody, CAMPGROUNDS, SOUTHEAST } from './fixtures.js'

const MAP_PATH = '/api/campgrounds/map'
const PLACEHOLDER = 'Search a place, or describe what you want'

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Records every campground list or map request the page makes. */
function watchCampgroundRequests(page) {
  const seen = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname === MAP_PATH || url.pathname === '/api/campgrounds') seen.push(url)
  })
  return seen
}

const overlay = (page) => page.getByTestId('map-overlay')

test.describe('before JavaScript runs', () => {
  test('the splash is visible when scripts are blocked', async ({ page }) => {
    await mockNetwork(page)
    await page.route((url) => /\.(jsx?|mjs)$|\/@vite|\/@react-refresh/.test(url.pathname), (route) => route.abort())
    await page.goto('/?region=southeast')
    await expect(page.getByTestId('splash')).toBeVisible()
    await expect(page.getByTestId('splash')).toContainText('CampScout')
  })

  test.describe('with JavaScript disabled', () => {
    test.use({ javaScriptEnabled: false })

    test('the splash says that JavaScript is needed', async ({ page }) => {
      await page.goto('/?region=southeast')
      await expect(page.getByTestId('splash')).toBeVisible()
      // Playwright's text selectors skip <noscript>, so select the element.
      const notice = page.locator('noscript p')
      await expect(notice).toBeVisible()
      await expect(notice).toHaveText(/CampScout needs JavaScript/)
    })
  })
})

test('opening a region makes one campground request, and panning makes none', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  const requests = watchCampgroundRequests(page)
  await page.goto('/?region=southeast')
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  await page.waitForTimeout(1500)

  expect(requests.map((u) => u.pathname)).toEqual([MAP_PATH])
  expect(requests[0].searchParams.get('region')).toBe('southeast')
  expect(requests[0].searchParams.has('bbox')).toBe(false)

  // Pan and zoom.
  await page.evaluate(() => { window.__campscoutMap.setView([33, -84], 9, { animate: false }) })
  await page.evaluate(() => { window.__campscoutMap.panBy([200, 100]) })
  // Choosing dates does not change which campgrounds are on the map.
  const d = new Date(); d.setDate(d.getDate() + 20)
  const fmt = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`
  const arrive = page.getByPlaceholder('Select date').first()
  await arrive.fill(fmt)
  await arrive.press('Enter')
  await page.waitForTimeout(1500)
  expect(requests).toHaveLength(1)
})

// On a slow phone, waiting for the map code before asking for the data costs seconds.
test('the campground request does not wait for the map code', async ({ page }) => {
  await mockNetwork(page)
  const requests = watchCampgroundRequests(page)
  let release
  const held = new Promise((resolve) => { release = resolve })
  await page.route((url) => url.pathname === '/src/Dashboard.jsx', async (route) => {
    await held
    return route.continue()
  })
  await page.goto('/?region=southeast', { waitUntil: 'commit' })

  await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(1)
  await expect(page.locator('.leaflet-container')).toHaveCount(0)
  release()
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  await page.waitForTimeout(500)
  expect(requests.map((u) => u.pathname + u.search)).toEqual([`${MAP_PATH}?region=southeast`])
})

test('changing a filter makes one more request with that filter', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  const requests = watchCampgroundRequests(page)
  await page.goto('/?region=southeast')
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()

  await page.getByText('Showers', { exact: true }).click()
  await expect.poll(() => requests.length).toBe(2)
  await page.waitForTimeout(800)
  expect(requests).toHaveLength(2)
  expect(requests[1].searchParams.get('has_showers')).toBe('true')
})

test('regions are fetched once, from the home screen to the map', async ({ page }) => {
  await mockNetwork(page)
  let regionRequests = 0
  page.on('request', (req) => { if (new URL(req.url()).pathname === '/api/regions') regionRequests += 1 })
  await page.goto('/')
  await page.getByRole('button', { name: /Southeast/ }).click()
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  expect(regionRequests).toBe(1)
})

test('tiles are only requested at the fitted zoom, and the state file is not downloaded', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockNetwork(page)
  const zooms = new Set()
  let stateFile = 0
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (/tile\./.test(url.hostname)) zooms.add(Number(url.pathname.split('/')[1]))
    if (url.pathname.endsWith('us-states.geojson')) stateFile += 1
  })
  await page.goto('/?region=southeast')
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  await page.waitForTimeout(1000)
  const fit = await page.evaluate(() => window.__campscoutMap.getZoom())
  expect([...zooms]).toEqual([Math.round(fit)])
  expect(stateFile).toBe(0)
})

test('a slow API shows the loading overlay, then "Waking the server", then the markers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  await page.route((url) => url.pathname === MAP_PATH, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 7000))
    return json(route, mapBody(CAMPGROUNDS))
  })
  await page.goto('/?region=southeast')

  await expect(overlay(page)).toContainText('Loading campgrounds')
  await expect(overlay(page)).not.toContainText('Waking the server')
  await expect(overlay(page)).toContainText('Waking the server', { timeout: 6000 })
  await expect(overlay(page)).toHaveCount(0, { timeout: 8000 })
  expect(await page.locator('.leaflet-marker-pane .leaflet-marker-icon').count()).toBeGreaterThan(0)
})

test('a failed request shows an error, and Retry works', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockNetwork(page)
  let fail = true
  await page.route((url) => url.pathname === MAP_PATH, (route) =>
    fail ? json(route, { detail: 'boom' }, 500) : json(route, mapBody(CAMPGROUNDS))
  )
  await page.goto('/?region=southeast')

  await expect(overlay(page).getByRole('alert')).toContainText('could not be loaded')
  fail = false
  await overlay(page).getByRole('button', { name: 'Retry' }).click()
  await expect(overlay(page)).toHaveCount(0)
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
})

test('the home screen offers Retry when regions cannot be loaded', async ({ page }) => {
  await mockNetwork(page)
  let fail = true
  await page.route((url) => url.pathname === '/api/regions', (route) =>
    fail ? json(route, {}, 500) : json(route, [SOUTHEAST])
  )
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('could not be loaded')
  fail = false
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('button', { name: /Southeast/ })).toBeVisible()
})

test('land badges are drawn under clusters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  // Two campgrounds just north of the Talladega NF badge, so their cluster
  // bubble sits on top of it.
  const near = [1, 2].map((id) => ({ ...CAMPGROUNDS[0], id, location: { lat: 33.47, lon: -86.10 + id * 0.001 } }))
  await page.route((url) => url.pathname === MAP_PATH, (route) => json(route, mapBody(near)))
  await page.goto('/?region=southeast')
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  await page.evaluate(() => { window.__campscoutMap.setView([33.45, -86.10], 7, { animate: false }) })
  const cluster = page.locator('[class*="cluster"]', { hasText: /^2$/ }).last()
  await expect(cluster).toBeVisible()
  const onTop = await cluster.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const badges = [...document.querySelectorAll('.feature-marker')].map((b) => b.getBoundingClientRect())
    const overlapping = badges.filter((b) => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)
    // Sample the whole bubble: nothing from the badge layer may be on top of it.
    let covered = 0
    for (let x = r.left + 6; x <= r.right - 6; x += 4) {
      for (let y = r.top + 6; y <= r.bottom - 6; y += 4) {
        if (document.elementFromPoint(x, y)?.closest('.feature-marker')) covered += 1
      }
    }
    return { overlapping: overlapping.length, covered }
  })
  expect(onTop.overlapping).toBeGreaterThan(0)
  expect(onTop.covered).toBe(0)
})

const rectsOverlap = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

for (const width of [1024, 1300]) {
  test(`with the detail panel open at ${width}px, map controls do not overlap`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    // The longest badge text.
    await mockNetwork(page, {
      status: { last_sync_at: new Date(Date.now() - 80 * 3600e3).toISOString(), age_hours: 80, stale: true, stale_after_hours: 36 },
    })
    await page.goto('/?region=southeast')
    await page.waitForFunction(() => window.__campscoutMap)
  await page.evaluate(() => { window.__campscoutMap.setView([33.75, -84.39], 11, { animate: false }) })
    await page.locator('[title="Atlanta Camp"]').click()
    await expect(page.getByRole('tab', { name: /Overview/ })).toBeVisible()
    await page.waitForTimeout(500)

    const parts = {
      legend: page.getByRole('button', { name: 'Map legend' }),
      badge: page.getByRole('status').filter({ hasText: 'Data may be out of date' }),
      attribution: page.locator('.leaflet-control-attribution'),
      zoom: page.locator('.leaflet-control-zoom'),
      layers: page.locator('.leaflet-control-layers'),
    }
    const map = await page.locator('.leaflet-container').boundingBox()
    const boxes = []
    for (const [name, locator] of Object.entries(parts)) {
      const box = await locator.boundingBox()
      expect(box.x, `${name} inside the map`).toBeGreaterThanOrEqual(map.x - 1)
      expect(box.x + box.width, `${name} inside the map`).toBeLessThanOrEqual(map.x + map.width + 1)
      boxes.push([name, box])
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(rectsOverlap(boxes[i][1], boxes[j][1]), `${boxes[i][0]} overlaps ${boxes[j][0]}`).toBe(false)
      }
    }
  })
}

test('on a phone the filter button does not cover the open detail panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockNetwork(page)
  await page.goto('/?region=southeast')
  await expect(page.getByRole('button', { name: 'Toggle filters' })).toBeVisible()
  await page.waitForFunction(() => window.__campscoutMap)
  await page.evaluate(() => { window.__campscoutMap.setView([33.75, -84.39], 11, { animate: false }) })
  await page.locator('[title="Atlanta Camp"]').click()
  await expect(page.getByRole('tab', { name: /Overview/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Toggle filters' })).toBeHidden()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Toggle filters' })).toBeVisible()
  await expect(page.getByPlaceholder(PLACEHOLDER)).toBeVisible()
})

for (const width of [320, 390]) {
  test(`on a ${width}px phone the bottom controls do not overlap`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    // The longest badge text.
    await mockNetwork(page, {
      status: { last_sync_at: new Date(Date.now() - 80 * 3600e3).toISOString(), age_hours: 80, stale: true, stale_after_hours: 36 },
    })
    await page.goto('/?region=southeast')
    await expect(overlay(page)).toHaveCount(0)

    const parts = {
      filters: page.getByRole('button', { name: 'Toggle filters' }),
      legend: page.getByRole('button', { name: 'Map legend' }),
      badge: page.getByRole('status').filter({ hasText: 'Data may be out of date' }),
      attribution: page.locator('.leaflet-control-attribution'),
    }
    // Polled: the offsets follow the attribution's measured height.
    await expect.poll(async () => {
      const boxes = []
      for (const [name, locator] of Object.entries(parts)) boxes.push([name, await locator.boundingBox()])
      return boxes.flatMap(([a, boxA], i) =>
        boxes.slice(i + 1).filter(([, boxB]) => rectsOverlap(boxA, boxB)).map(([b]) => `${a} overlaps ${b}`))
    }).toEqual([])
  })
}
