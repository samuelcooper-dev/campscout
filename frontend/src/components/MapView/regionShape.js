import { useEffect, useMemo, useState } from 'react'
import L from 'leaflet'
import { union } from '@turf/union'
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import { featureCollection, point } from '@turf/helpers'

// Census state name to 2-letter code. us-states.geojson only carries names.
const STATE_ABBR = {
  'Alabama': 'AL', 'Alaska': 'AK', 'Arizona': 'AZ', 'Arkansas': 'AR',
  'California': 'CA', 'Colorado': 'CO', 'Connecticut': 'CT', 'Delaware': 'DE',
  'Florida': 'FL', 'Georgia': 'GA', 'Hawaii': 'HI', 'Idaho': 'ID',
  'Illinois': 'IL', 'Indiana': 'IN', 'Iowa': 'IA', 'Kansas': 'KS',
  'Kentucky': 'KY', 'Louisiana': 'LA', 'Maine': 'ME', 'Maryland': 'MD',
  'Massachusetts': 'MA', 'Michigan': 'MI', 'Minnesota': 'MN', 'Mississippi': 'MS',
  'Missouri': 'MO', 'Montana': 'MT', 'Nebraska': 'NE', 'Nevada': 'NV',
  'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY',
  'North Carolina': 'NC', 'North Dakota': 'ND', 'Ohio': 'OH', 'Oklahoma': 'OK',
  'Oregon': 'OR', 'Pennsylvania': 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC',
  'South Dakota': 'SD', 'Tennessee': 'TN', 'Texas': 'TX', 'Utah': 'UT',
  'Vermont': 'VT', 'Virginia': 'VA', 'Washington': 'WA', 'West Virginia': 'WV',
  'Wisconsin': 'WI', 'Wyoming': 'WY', 'District of Columbia': 'DC',
  'Puerto Rico': 'PR',
}

// The generalized coastline in us-states.geojson sits slightly inland of the
// real one, so point-in-region checks allow this much slack (about 10 km).
const COAST_TOLERANCE_DEG = 0.1
const WORLD_RING = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]

/**
 * Dissolve the region's states into one outline and build the mask that
 * covers everything outside it. Returns null if no state matched.
 */
export function buildRegionShape(statesGeoJson, stateCodes) {
  const codes = new Set(stateCodes)
  const members = statesGeoJson.features.filter(
    (f) => codes.has(STATE_ABBR[f.properties.NAME])
  )
  if (!members.length) return null

  const outline = members.length === 1 ? members[0] : union(featureCollection(members))
  if (!outline) return null

  const polygons = outline.geometry.type === 'Polygon'
    ? [outline.geometry.coordinates]
    : outline.geometry.coordinates

  // World rectangle with each exterior ring cut out as a hole. Interior rings
  // of the outline (enclaves outside the region) become their own mask polygons.
  const holes = polygons.map((rings) => rings[0])
  const enclaves = polygons.flatMap((rings) => rings.slice(1).map((ring) => [ring]))
  const mask = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'MultiPolygon', coordinates: [[WORLD_RING, ...holes], ...enclaves] },
  }

  return {
    outline,
    mask,
    members: featureCollection(members),
    bounds: L.geoJSON(outline).getBounds(),
  }
}

/** True if the point is inside the region outline, or within coastline tolerance of it. */
export function isInsideShape(shape, lat, lon) {
  const t = COAST_TOLERANCE_DEG
  const offsets = [[0, 0], [t, 0], [-t, 0], [0, t], [0, -t], [t, t], [t, -t], [-t, t], [-t, -t]]
  return offsets.some(([dLat, dLon]) =>
    booleanPointInPolygon(point([lon + dLon, lat + dLat]), shape.outline)
  )
}

export function isInsideBbox(bbox, lat, lon) {
  return lat >= bbox.min_lat && lat <= bbox.max_lat && lon >= bbox.min_lon && lon <= bbox.max_lon
}

/**
 * Bounds the map is locked to: the API bbox merged with the real outline
 * (the bbox clips parts of some states, e.g. the West Virginia panhandle),
 * plus a small margin so the border line is not flush with the map edge.
 */
export function lockBoundsFor(regionData, shape) {
  const b = regionData?.bbox
  if (!b) return null
  const bounds = L.latLngBounds([b.min_lat, b.min_lon], [b.max_lat, b.max_lon])
  if (shape) bounds.extend(shape.bounds)
  return bounds.pad(0.03)
}

let statesRequest = null
function loadStates() {
  if (!statesRequest) {
    statesRequest = fetch('/us-states.geojson')
      .then((r) => {
        if (!r.ok) throw new Error(`us-states.geojson ${r.status}`)
        return r.json()
      })
      .catch((err) => {
        statesRequest = null
        throw err
      })
  }
  return statesRequest
}

/**
 * Loads the state boundaries once and builds the outline for the region.
 * `ready` becomes true when the outline is built or loading failed, so callers
 * can wait for one result instead of fitting twice.
 */
export function useRegionShape(regionData) {
  const [states, setStates] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    loadStates().then(setStates).catch(() => setFailed(true))
  }, [])

  const shape = useMemo(
    () => (states && regionData ? buildRegionShape(states, regionData.states) : null),
    [states, regionData]
  )

  return { shape, ready: Boolean(regionData) && (Boolean(states) || failed), failed }
}
