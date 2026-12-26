import { useEffect, useMemo, useState } from 'react'
import L from 'leaflet'
import REGION_BOUNDS from '../../data/regionBounds.json'

// Outlines are built ahead of time by scripts/build-region-outlines.mjs. Each
// region is its own chunk, so only the one being viewed is downloaded.
const outlines = import.meta.glob('../../data/regions/*.json', { import: 'default' })

// The generalized coastline sits slightly inland of the real one, so
// point-in-region checks allow this much slack (about 10 km).
const COAST_TOLERANCE_DEG = 0.1
const WORLD_RING = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]

/**
 * Bounds the map is locked to: the region outline plus a small margin so the
 * border line is not flush with the map edge. Available at once, so the map can
 * be created already fitted.
 */
export function lockBoundsFor(regionId) {
  const bounds = REGION_BOUNDS[regionId]
  return bounds ? L.latLngBounds(bounds).pad(0.03) : null
}

const feature = (coordinates) => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'MultiPolygon', coordinates },
})

/** Turns a stored {outline, borders} into the layers and the mask. */
export function buildRegionShape({ outline, borders }) {
  // World rectangle with each exterior ring cut out as a hole. Interior rings
  // of the outline (enclaves outside the region) become their own mask polygons.
  const holes = outline.map((rings) => rings[0])
  const enclaves = outline.flatMap((rings) => rings.slice(1).map((ring) => [ring]))
  return {
    polygons: outline,
    outline: feature(outline),
    members: feature(borders),
    mask: feature([[WORLD_RING, ...holes], ...enclaves]),
    bounds: L.latLngBounds(outline.flatMap((rings) => rings[0].map(([lon, lat]) => [lat, lon]))),
  }
}

// Even-odd ray cast over every ring of a polygon, so holes count as outside.
function inPolygon(rings, x, y) {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

/** True if the point is inside the region outline, or within coastline tolerance of it. */
export function isInsideShape(shape, lat, lon) {
  const t = COAST_TOLERANCE_DEG
  const offsets = [[0, 0], [t, 0], [-t, 0], [0, t], [0, -t], [t, t], [t, -t], [-t, t], [-t, -t]]
  return offsets.some(([dLat, dLon]) =>
    shape.polygons.some((rings) => inPolygon(rings, lon + dLon, lat + dLat))
  )
}

/** Loads the outline for the region. `failed` means: mask the bounds instead. */
export function useRegionShape(regionId) {
  const [loaded, setLoaded] = useState({ id: null, data: null })

  useEffect(() => {
    let stale = false
    const load = outlines[`../../data/regions/${regionId}.json`]
    Promise.resolve(load ? load() : null)
      .catch((err) => {
        console.error('Region outline failed to load:', err)
        return null
      })
      .then((data) => { if (!stale) setLoaded({ id: regionId, data }) })
    return () => { stale = true }
  }, [regionId])

  const ready = loaded.id === regionId
  const shape = useMemo(
    () => (ready && loaded.data ? buildRegionShape(loaded.data) : null),
    [ready, loaded]
  )

  return { shape, failed: ready && !loaded.data }
}
