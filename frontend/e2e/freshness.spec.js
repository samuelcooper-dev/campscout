import { test, expect } from '@playwright/test'
import { mockNetwork, statusFor } from './fixtures.js'

// The "data as of" label comes from GET /api/status (the last finished daily
// sync), not from the campground rows.

test('shows how long ago the last sync finished', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page, { status: statusFor(5) })
  await page.goto('/?region=southeast')

  await expect(page.getByRole('status').filter({ hasText: 'Data as of 5h ago' })).toBeVisible()
})

test('warns in plain text when the last sync is older than 36 hours', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page, { status: statusFor(60) })
  await page.goto('/?region=southeast')

  await expect(page.getByRole('status').filter({ hasText: 'Data may be out of date' })).toBeVisible()
})

test('hides the badge quietly when /api/status fails', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const pageErrors = []
  const appLogs = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  // The browser itself logs "Failed to load resource" for a 404; that is not ours.
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) appLogs.push(msg.text())
  })
  await mockNetwork(page)
  // Registered after mockNetwork, so it takes precedence for this path.
  await page.route((url) => url.pathname === '/api/status', (route) =>
    route.fulfill({ status: 404, body: 'not found' })
  )
  await page.goto('/?region=southeast')

  // The rest of the app still works.
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible()
  await expect(page.getByText(/Data as of|Data may be out of date/)).toHaveCount(0)
  expect(pageErrors).toEqual([])
  expect(appLogs).toEqual([])
})

test('warns when no sync has been recorded', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockNetwork(page, {
    status: { last_sync_at: null, age_hours: null, stale: true, stale_after_hours: 36 },
  })
  await page.goto('/?region=southeast')

  await expect(page.getByRole('status').filter({ hasText: 'Data may be out of date' })).toBeVisible()
})
