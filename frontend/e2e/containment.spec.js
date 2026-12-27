import { readFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import { mockNetwork, SOUTHEAST } from './fixtures.js'

// The map must keep part of the region on screen, not just stay inside the
// rectangle around it. The check is independent of the app: it samples the
// visible view and tests each sample against the state polygons.

const source = new URL('../scripts/us-states.geojson', import.meta.url)
const NAMES = ['Florida', 'Georgia', 'Alabama', 'Mississippi', 'Tennessee', 'North Carolina',
  'South Carolina', 'Virginia', 'West Virginia', 'Kentucky', 'Arkansas']
const RINGS = JSON.parse(readFileSync(source, 'utf8')).features
  .filter((f) => NAMES.includes(f.properties.NAME))
  .flatMap((f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates))
  .map((polygon) => polygon[0])

function inRing(ring, x, y) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const STEPS = 24

/** Number of sample points (out of 625) across the view that fall in the region. */
async function regionSamples(page) {
  const points = await page.evaluate((steps) => {
    const map = window.__campscoutMap
    const size = map.getSize()
    const out = []
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const ll = map.containerPointToLatLng([(size.x * i) / steps, (size.y * j) / steps])
        out.push([ll.lng, ll.lat])
      }
    }
    return out
  }, STEPS)
  return points.filter(([x, y]) => RINGS.some((ring) => inRing(ring, x, y))).length
}

/** Waits for pans and pull-backs to finish. */
async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => {
    const map = window.__campscoutMap
    let timer = setTimeout(done, 450)
    function restart() { clearTimeout(timer); timer = setTimeout(done, 450) }
    function done() { map.off('move zoom', restart); resolve() }
    map.on('move zoom', restart)
  }))
}

async function open(page) {
  await mockNetwork(page)
  // No campgrounds, so that nothing but the region itself can hold the view.
  await page.route((url) => url.pathname === '/api/campgrounds/map', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"total":0}' })
  )
  await page.goto(`/?region=${SOUTHEAST.id}`)
  await expect.poll(() => page.evaluate(() => {
    const map = window.__campscoutMap
    return Boolean(map?.options.maxBounds) && map.getMinZoom() > 0
  }), { timeout: 15_000 }).toBe(true)
  await expect(page.getByTestId('map-overlay')).toHaveCount(0)
  // The outline arrives separately.
  await expect(page.locator('.leaflet-overlay-pane path').first()).toBeAttached()
  await settle(page)
}

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 2560, height: 1080 },
]

const TARGETS = ['NW', 'NE', 'SW', 'SE', 'N', 'S', 'E', 'W']

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport })

    test('part of the region stays on screen in every corner at several zooms', async ({ page }) => {
      test.setTimeout(90_000)
      await open(page)
      const min = await page.evaluate(() => window.__campscoutMap.getMinZoom())
      for (const zoom of [min, min + 1, min + 2.5, 8, 10]) {
        for (const target of TARGETS) {
          await page.evaluate(([t, z]) => {
            const map = window.__campscoutMap
            const b = map.options.maxBounds
            const mid = b.getCenter()
            const lat = t.includes('N') ? b.getNorth() : t.includes('S') ? b.getSouth() : mid.lat
            const lng = t.includes('W') ? b.getWest() : t.includes('E') ? b.getEast() : mid.lng
            map.setView([lat, lng], z, { animate: false })
          }, [target, zoom])
          await settle(page)
          expect(await regionSamples(page), `zoom ${zoom}, ${target}`).toBeGreaterThanOrEqual(3)
        }
      }
    })

    test('dragging toward the open Gulf is pulled back', async ({ page }) => {
      await open(page)
      await page.evaluate(() => { window.__campscoutMap.setView([30.2, -86], 8, { animate: false }) })
      await settle(page)
      const box = await page.locator('.leaflet-container').boundingBox()
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      // Drag the map up repeatedly, which moves the view south.
      for (let i = 0; i < 5; i++) {
        await page.mouse.move(cx, cy + box.height * 0.3)
        await page.mouse.down()
        await page.mouse.move(cx, cy - box.height * 0.3, { steps: 8 })
        await page.mouse.up()
      }
      await settle(page)
      expect(await regionSamples(page)).toBeGreaterThanOrEqual(3)
    })
  })
}
