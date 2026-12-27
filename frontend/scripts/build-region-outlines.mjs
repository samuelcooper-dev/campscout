// Builds the region outlines the map uses, so the browser does not download
// every state boundary and dissolve them itself.
//
//   npm run build:regions
//
// Run it again after changing a region's states, and commit the output:
//   src/data/regionBounds.json    bounds of every region, bundled with the map
//   src/data/regions/<id>.json    outline and state borders, loaded per region
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { union } from '@turf/union'
import { simplify } from '@turf/simplify'
import { featureCollection } from '@turf/helpers'

// Keep in step with the regions table (migration 004).
const REGIONS = {
  southeast: ['FL', 'GA', 'AL', 'MS', 'TN', 'NC', 'SC', 'VA', 'WV', 'KY', 'AR'],
  northeast: ['ME', 'NH', 'VT', 'MA', 'RI', 'CT', 'NY', 'NJ', 'PA', 'MD', 'DE'],
  great_lakes: ['OH', 'IN', 'IL', 'MI', 'WI', 'MN', 'IA', 'MO'],
  plains: ['ND', 'SD', 'NE', 'KS', 'OK', 'TX'],
  mountain: ['MT', 'ID', 'WY', 'CO', 'NM', 'UT', 'AZ', 'NV'],
  pacific_west: ['CA', 'OR', 'WA'],
}

// us-states.geojson only carries names.
const NAMES = {
  AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
}

const TOLERANCE_DEG = 0.005 // about 500 m
const round = (n) => Math.round(n * 1000) / 1000

const states = JSON.parse(readFileSync(new URL('./us-states.geojson', import.meta.url), 'utf8'))
const out = new URL('../src/data/', import.meta.url)
mkdirSync(new URL('regions/', out), { recursive: true })

// Simplified, rounded list of polygons for a Polygon or MultiPolygon feature.
function polygons(feature) {
  const { geometry } = simplify(feature, { tolerance: TOLERANCE_DEG, highQuality: true })
  const list = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  return list.map((rings) => rings.map((ring) => ring.map(([x, y]) => [round(x), round(y)])))
}

const bounds = {}
for (const [id, codes] of Object.entries(REGIONS)) {
  const members = codes.map((code) => {
    const feature = states.features.find((f) => f.properties.NAME === NAMES[code])
    if (!feature) throw new Error(`No boundary for ${code}`)
    return feature
  })
  const outline = polygons(union(featureCollection(members)))
  const points = outline.flatMap((rings) => rings[0])
  const lons = points.map((p) => p[0])
  const lats = points.map((p) => p[1])
  // [[south, west], [north, east]], as Leaflet takes it.
  bounds[id] = [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]]

  const borders = members.flatMap(polygons)
  writeFileSync(new URL(`regions/${id}.json`, out), JSON.stringify({ outline, borders }))
}
writeFileSync(new URL('regionBounds.json', out), `${JSON.stringify(bounds)}\n`)
console.log(bounds)
