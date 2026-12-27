import { test, expect } from '@playwright/test'
import { mockNetwork, CAMPGROUNDS } from './fixtures.js'

// URLs and text from the API must never become script, or reach the DOM as markup.

const EVIL_SVG = '<svg onload="window.__pwned=1">'

function detailBody(overrides) {
  return JSON.stringify({
    ...CAMPGROUNDS[0], description: 'Fixture.', phone: null, stay_limit: null,
    reservation_url: null, photo_urls: [], ...overrides,
  })
}

async function routeDetail(page, overrides) {
  // Registered after mockNetwork, so these take precedence for their paths.
  await page.route((url) => url.pathname === '/api/campgrounds/1', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: detailBody(overrides) })
  )
  await page.route((url) => url.pathname === '/api/campgrounds/1/availability', (route) => {
    const params = new URL(route.request().url()).searchParams
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        sites: [{
          rec_campsite_id: '1', name: 'Site 1', loop: 'A', site_type: 'STANDARD NONELECTRIC',
          reserve_type: 'online', available_dates: [params.get('start'), new Date(Date.parse(params.get('start')) + 86400000).toISOString().slice(0, 10)], total_dates: 2,
        }],
        available_site_count: 1, fcfs_only: false, walk_in_only: false, no_data: false, syncing: false,
        start: params.get('start'), end: params.get('end'),
      }),
    })
  })
}

async function openDetail(page, overrides) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  await routeDetail(page, overrides)
  await page.goto('/?region=southeast')
  await page.waitForFunction(() => window.__campscoutMap)
  await page.evaluate(() => { window.__campscoutMap.setView([33.75, -84.39], 11, { animate: false }) })
  await page.locator('[title="Atlanta Camp"]').click()
  await expect(page.getByRole('tab', { name: /Overview/ })).toBeVisible()
}

async function openAvailability(page) {
  const fmt = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`
  const arrive = new Date(); arrive.setDate(arrive.getDate() + 20)
  const depart = new Date(); depart.setDate(depart.getDate() + 22)
  const inputs = page.getByPlaceholder('Select date')
  await inputs.nth(0).fill(fmt(arrive)); await inputs.nth(0).press('Enter')
  await inputs.nth(1).fill(fmt(depart)); await inputs.nth(1).press('Enter')
  await page.getByRole('tab', { name: /Availability/ }).click()
  await expect(page.getByRole('heading', { name: 'Available sites' })).toBeVisible()
}

test('a javascript: reservation URL is not rendered as a link', async ({ page }) => {
  await openDetail(page, { reservation_url: 'javascript:alert(document.domain)' })
  await openAvailability(page)
  // Prove the section rendered, so a missing link means "filtered", not "never reached".
  await expect(page.getByRole('heading', { name: 'Available sites' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Reserve on Recreation.gov/ })).toHaveCount(0)
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0)
})

test('an https reservation URL still opens safely in a new tab', async ({ page }) => {
  await openDetail(page, { reservation_url: 'https://www.recreation.gov/camping/campgrounds/250001' })
  await openAvailability(page)
  const link = page.getByRole('link', { name: /Reserve on Recreation.gov/ })
  await expect(link).toHaveAttribute('href', 'https://www.recreation.gov/camping/campgrounds/250001')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noopener/)
  await expect(link).toHaveAttribute('rel', /noreferrer/)
})

test('only http(s) photo URLs are rendered', async ({ page }) => {
  await openDetail(page, {
    photo_urls: ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://cdn.recreation.gov/photo.jpg'],
  })
  const srcs = await page.locator('img[alt^="Photo "]').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src')))
  expect(srcs).toContain('https://cdn.recreation.gov/photo.jpg')
  expect(srcs.filter((s) => s && !/^https?:/.test(s))).toEqual([])
})

test('markup in a campground name, description or tags is shown as text, never parsed', async ({ page }) => {
  const evil = '<img src=x onerror="window.__pwned=1">Bad Camp'
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page)
  await routeDetail(page, { name: evil, description: evil, wildlife_tags: [EVIL_SVG], terrain_tags: ['<b>x</b>'] })
  await page.route((url) => url.pathname === '/api/campgrounds', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ ...CAMPGROUNDS[0], name: evil, wildlife_tags: [EVIL_SVG], terrain_tags: ['<b>x</b>'] }],
        total: 1, limit: 200, offset: 0,
      }),
    })
  )
  await page.goto('/?region=southeast')
  await page.waitForFunction(() => window.__campscoutMap)
  await page.evaluate(() => { window.__campscoutMap.setView([33.75, -84.39], 11, { animate: false }) })
  await page.locator('.leaflet-marker-icon.campground-marker').first().click()
  const panel = page.getByRole('complementary').filter({ hasText: 'Bad Camp' })
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('<img src=x onerror=')

  expect(await page.evaluate(() => window.__pwned)).toBeUndefined()
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  await expect(panel.locator('b')).toHaveCount(0)
})
