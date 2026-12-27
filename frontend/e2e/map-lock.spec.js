import { test, expect } from '@playwright/test'
import { mockNetwork } from './fixtures.js'

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 2560, height: 1080 },
]

const EPS = 0.011 // zoom comparison tolerance (zoomSnap is 0.25)

/**
 * Reads the map state and checks the lock invariants in the page, using the
 * Leaflet handle exposed in dev builds. The expected fit zoom is computed here
 * from maxBounds and the container size, independently of the app's own
 * getBoundsZoom call.
 */
function readMap(page) {
  return page.evaluate(() => {
    const map = window.__campscoutMap
    if (!map || !map.options.maxBounds) return null

    const mb = map.options.maxBounds
    // Real container size from the DOM. map.getSize() is cached by Leaflet and
    // would hide a missed resize.
    const el = map.getContainer()
    const size = { x: el.clientWidth, y: el.clientHeight }
    const zoom = map.getZoom()

    // Largest zoom (in 0.25 steps) at which the whole of maxBounds fits.
    let fit = 0
    for (let z = 0; z <= 18; z += 0.25) {
      const nw = map.project(mb.getNorthWest(), z)
      const se = map.project(mb.getSouthEast(), z)
      if (se.x - nw.x <= size.x && se.y - nw.y <= size.y) fit = z
      else break
    }

    const nwNow = map.project(mb.getNorthWest(), zoom)
    const seNow = map.project(mb.getSouthEast(), zoom)
    const regionPx = { w: seNow.x - nwNow.x, h: seNow.y - nwNow.y }

    const vb = map.getBounds()
    const c = map.getCenter()
    return {
      zoom,
      minZoom: map.getMinZoom(),
      fit,
      size: { w: size.x, h: size.y },
      regionPx,
      center: { lat: c.lat, lng: c.lng },
      centerPx: map.project(c, zoom),
      // Per axis, because Leaflet only keeps the view inside maxBounds along
      // an axis where the viewport is smaller than the region. Along a looser
      // axis it just keeps the whole region visible, so the center may sit
      // outside the bounds there.
      centerInsideLng: c.lng >= mb.getWest() && c.lng <= mb.getEast(),
      centerInsideLat: c.lat >= mb.getSouth() && c.lat <= mb.getNorth(),
      view: { s: vb.getSouth(), n: vb.getNorth(), w: vb.getWest(), e: vb.getEast() },
      max: { s: mb.getSouth(), n: mb.getNorth(), w: mb.getWest(), e: mb.getEast() },
      // 2 px in degrees of longitude. Leaflet snaps the view to whole pixels,
      // so comparisons against maxBounds need sub-pixel slack.
      tol: (2 * 360) / (256 * Math.pow(2, zoom)),
      // Leaflet ignores zoom requests while a zoom animation runs, so tests wait for it.
      animating: Boolean(map._animatingZoom),
      viscosity: map.options.maxBoundsViscosity,
      bounce: map.options.bounceAtZoomLimits,
    }
  })
}

/** Lock invariants that must hold in every state. */
function expectLockValid(s) {
  expect(s, 'map handle and maxBounds must exist').not.toBeNull()
  expect(s.viscosity).toBe(1)
  expect(s.bounce).toBe(false)
  expect(Math.abs(s.minZoom - s.fit)).toBeLessThan(EPS)
  expect(s.zoom).toBeGreaterThanOrEqual(s.minZoom - EPS)

  const tol = s.tol
  // Where the viewport is smaller than the region in a dimension, the view
  // (and so the center) must sit inside maxBounds in that dimension.
  if (s.size.w <= s.regionPx.w + 1) {
    expect(s.centerInsideLng).toBe(true)
    expect(s.view.w).toBeGreaterThanOrEqual(s.max.w - tol)
    expect(s.view.e).toBeLessThanOrEqual(s.max.e + tol)
  }
  if (s.size.h <= s.regionPx.h + 1) {
    expect(s.centerInsideLat).toBe(true)
    expect(s.view.s).toBeGreaterThanOrEqual(s.max.s - tol)
    expect(s.view.n).toBeLessThanOrEqual(s.max.n + tol)
  }
}

async function openSoutheast(page) {
  await mockNetwork(page)
  await page.goto('/?region=southeast')
  await expect(page.locator('.leaflet-container')).toBeVisible()
  // Wait for the lock to be applied and the map to settle at the fit zoom.
  await expect
    .poll(async () => {
      const s = await readMap(page)
      return s !== null && s.minZoom > 0 && Math.abs(s.zoom - s.minZoom) < EPS
    }, { timeout: 15_000 })
    .toBe(true)
  // The loading overlay blocks the mouse until the markers are drawn.
  await expect(page.getByTestId('map-overlay')).toHaveCount(0)
}

async function settle(page, predicate, timeout = 6000) {
  await expect
    .poll(async () => {
      const s = await readMap(page)
      return s !== null && !s.animating && predicate(s)
    }, { timeout })
    .toBe(true)
}

async function dragMap(page, dx, dy) {
  const box = await page.locator('.leaflet-container').boundingBox()
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  // Several shorter drags: a single huge one can leave the viewport.
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + dx / 2, cy + dy / 2, { steps: 6 })
    await page.mouse.move(cx + dx, cy + dy, { steps: 6 })
    await page.mouse.up()
  }
}

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport })

    test('opens at the fit zoom with the whole region visible', async ({ page }) => {
      await openSoutheast(page)
      const s = await readMap(page)
      expectLockValid(s)
      expect(Math.abs(s.zoom - s.minZoom)).toBeLessThan(EPS)

      // The whole region is in view...
      expect(s.view.w).toBeLessThanOrEqual(s.max.w + s.tol)
      expect(s.view.e).toBeGreaterThanOrEqual(s.max.e - s.tol)
      expect(s.view.s).toBeLessThanOrEqual(s.max.s + s.tol)
      expect(s.view.n).toBeGreaterThanOrEqual(s.max.n - s.tol)

      // ...and the fit is tight in at least one dimension. zoomSnap is 0.25,
      // so the viewport is at most 2^0.25 (about 19%) larger than the region.
      const tightW = s.size.w <= s.regionPx.w * 1.2
      const tightH = s.size.h <= s.regionPx.h * 1.2
      expect(tightW || tightH).toBe(true)
    })

    test('dragging far in every direction stays inside maxBounds', async ({ page }) => {
      await openSoutheast(page)

      // At the fit zoom, drag in each direction. The region cannot leave the view.
      const dirs = [[-4000, 0], [4000, 0], [0, -4000], [0, 4000], [-3000, -3000], [3000, 3000]]
      for (const [dx, dy] of dirs) {
        await dragMap(page, dx, dy)
        expectLockValid(await readMap(page))
      }

      // Zoom in two levels so the viewport is smaller than the region, then drag again.
      await page.evaluate(() => {
        const map = window.__campscoutMap
        map.setZoom(map.getMinZoom() + 2, { animate: false })
      })
      for (const [dx, dy] of dirs) {
        await dragMap(page, dx, dy)
        const s = await readMap(page)
        expectLockValid(s)
        // Zoomed in, the whole view must be inside maxBounds, not just the center.
        expect(s.view.w).toBeGreaterThanOrEqual(s.max.w - s.tol)
        expect(s.view.e).toBeLessThanOrEqual(s.max.e + s.tol)
        expect(s.view.s).toBeGreaterThanOrEqual(s.max.s - s.tol)
        expect(s.view.n).toBeLessThanOrEqual(s.max.n + s.tol)
      }
    })

    test('zoom out stops at minZoom, zoom in works', async ({ page }) => {
      await openSoutheast(page)
      const start = await readMap(page)
      const box = await page.locator('.leaflet-container').boundingBox()
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2

      // Zoom in with the control, then with the wheel.
      await page.locator('.leaflet-control-zoom-in').click()
      await settle(page, (s) => s.zoom > start.minZoom + 0.5)
      await page.mouse.move(cx, cy)
      await page.mouse.wheel(0, -600)
      await settle(page, (s) => s.zoom > start.minZoom + 1)

      // Zoom out with the wheel, well past the limit.
      await page.mouse.wheel(0, 6000)
      await settle(page, (s) => s.zoom <= s.minZoom + EPS)
      let s = await readMap(page)
      expect(s.zoom).toBeGreaterThanOrEqual(s.minZoom - EPS)
      expectLockValid(s)

      // Zoom out with the control, more times than there are zoom levels.
      await page.locator('.leaflet-control-zoom-in').click()
      await settle(page, (m) => m.zoom > m.minZoom + 0.5)
      for (let i = 0; i < 6; i++) await page.locator('.leaflet-control-zoom-out').click({ force: true })
      await settle(page, (m) => m.zoom <= m.minZoom + EPS)
      s = await readMap(page)
      expect(s.zoom).toBeGreaterThanOrEqual(s.minZoom - EPS)
      expect(await page.locator('.leaflet-control-zoom-out.leaflet-disabled').count()).toBe(1)
      expectLockValid(s)
    })

    test('opening and closing the panels keeps the lock valid', async ({ page }) => {
      await openSoutheast(page)

      // Filter panel. On narrow screens it is a bottom sheet toggled by the FAB;
      // on wide screens it is always docked, so there is nothing to toggle.
      const fab = page.getByRole('button', { name: 'Toggle filters' })
      if (await fab.isVisible()) {
        await fab.click()
        await settle(page, (s) => s !== null)
        let s = await readMap(page)
        expectLockValid(s)
        expect(Math.abs(s.zoom - s.minZoom)).toBeLessThan(EPS) // still the full view
        await fab.click()
        s = await readMap(page)
        expectLockValid(s)
        expect(Math.abs(s.zoom - s.minZoom)).toBeLessThan(EPS)
      }

      // Detail panel. Zoom to a campground so its marker is not inside a cluster.
      await page.evaluate(() => { window.__campscoutMap.setView([33.75, -84.39], 11, { animate: false }) })
      await page.locator('[title="Atlanta Camp"]').click()
      await expect(page.locator('aside').filter({ hasText: 'Atlanta Camp' })).toBeVisible()
      await settle(page, (s) => s !== null)
      expectLockValid(await readMap(page))

      // With the panel open, return to the full view. Closing the panel makes
      // the container wider, so the fit zoom changes and the map must follow it.
      await page.evaluate(() => {
        const map = window.__campscoutMap
        map.setZoom(map.getMinZoom(), { animate: false })
      })
      await settle(page, (s) => Math.abs(s.zoom - s.minZoom) < EPS)
      expectLockValid(await readMap(page))

      await page.getByRole('button', { name: 'Close' }).click()
      await expect(page.locator('aside').filter({ hasText: 'fixture campground' })).toHaveCount(0)
      await settle(page, (s) => Math.abs(s.minZoom - s.fit) < EPS && Math.abs(s.zoom - s.minZoom) < EPS)
      expectLockValid(await readMap(page))
    })

    test('a search outside the region does not move the map and shows a message', async ({ page }) => {
      await openSoutheast(page)
      const before = await readMap(page)

      const input = page.getByPlaceholder('Search a place, or describe what you want')
      await input.fill('Denver')
      await page.getByText('Denver, Colorado, United States').click()

      await expect(page.getByRole('status').filter({ hasText: 'That location is outside the Southeast.' })).toBeVisible()
      await page.waitForTimeout(2500) // longer than a flyTo would take
      const after = await readMap(page)
      expect(after.zoom).toBeCloseTo(before.zoom, 2)
      // Compared in pixels: Leaflet rounds the pixel origin, so the center can
      // differ by a fraction of a pixel without the map having moved.
      expect(Math.abs(after.centerPx.x - before.centerPx.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(after.centerPx.y - before.centerPx.y)).toBeLessThanOrEqual(1)
      expectLockValid(after)

      // Control: a place inside the region does move the map and shows no message.
      await input.fill('Asheville')
      await page.getByText('Asheville, North Carolina, United States').click()
      await settle(page, (s) => s.zoom >= 10 && Math.abs(s.center.lat - 35.5951) < 0.5, 10_000)
      expectLockValid(await readMap(page))
      await expect(page.getByText('That location is outside')).toHaveCount(0)
    })

    test('resizing and rotating re-fit the map', async ({ page }) => {
      await openSoutheast(page)
      const { width, height } = viewport

      const sizes = [
        { width: height, height: width }, // rotate
        { width, height }, // rotate back
        { width: Math.round(width * 0.6), height: Math.round(height * 0.7) }, // shrink
        { width, height },
      ]
      for (const size of sizes) {
        await page.setViewportSize(size)
        // Still at the full view, so the zoom must follow the new fit zoom.
        await settle(page, (s) => s !== null && Math.abs(s.minZoom - s.fit) < EPS && Math.abs(s.zoom - s.minZoom) < EPS)
        const s = await readMap(page)
        expectLockValid(s)
        expect(s.view.w).toBeLessThanOrEqual(s.max.w + s.tol)
        expect(s.view.e).toBeGreaterThanOrEqual(s.max.e - s.tol)
        expect(s.view.s).toBeLessThanOrEqual(s.max.s + s.tol)
        expect(s.view.n).toBeGreaterThanOrEqual(s.max.n - s.tol)
      }
    })
  })
}
