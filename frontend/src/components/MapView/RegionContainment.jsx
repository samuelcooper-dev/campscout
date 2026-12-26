import { useEffect } from 'react'
import L from 'leaflet'
import { useMap } from 'react-leaflet'

// maxBounds is a rectangle, and a region is not: large corners of the rectangle
// are open water or a neighbouring state. After every move, if no part of the
// region (and no campground) is on screen near the middle, pan back toward it.

// The nearest part of the region must be this close to the centre, as a share of
// the distance from the centre to the nearer edge.
const REACH = 0.5

// Islands smaller than this (square degrees, roughly 200 km2) are specks on
// screen: the view is not left on one, or pulled to one, unless it is centred
// on it.
const MIN_AREA = 0.02

function area(ring) {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  }
  return Math.abs(sum) / 2
}

// Nearest point of any ring to `p`, and whether `p` is inside one of them.
function locate(rings, p) {
  let inside = false
  let best = Infinity
  let nearest = null
  for (const { points: ring, major } of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j]
      const b = ring[i]
      if ((b.y > p.y) !== (a.y > p.y) && p.x < ((a.x - b.x) * (p.y - b.y)) / (a.y - b.y) + b.x) {
        inside = !inside
      }
      const dx = b.x - a.x
      const dy = b.y - a.y
      const length = dx * dx + dy * dy
      const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0
      const x = a.x + t * dx
      const y = a.y + t * dy
      const d = Math.hypot(p.x - x, p.y - y)
      if (major && d < best) {
        best = d
        nearest = L.point(x, y)
      }
    }
  }
  return { inside, nearest, distance: best }
}

export function RegionContainment({ shape, campgrounds }) {
  const map = useMap()

  useEffect(() => {
    if (!shape) return undefined
    // Projected once at zoom 0; other zooms are a multiple of this.
    const rings = shape.polygons.flatMap((polygon) =>
      polygon.map((ring) => ({
        major: area(ring) >= MIN_AREA,
        points: ring.map(([lon, lat]) => map.project([lat, lon], 0)),
      }))
    )
    let frame = null
    let lastCorrected = ''
    let pressed = false
    let correcting = false

    function check() {
      // Moving the map while it is held would undo the drag's own maxBounds
      // limits. Releasing runs this again.
      if (pressed || map.dragging.moving()) return
      correcting = false
      const view = map.getBounds()
      if (view.contains(shape.bounds)) return
      // A campground in view counts: some sit just off the generalized coast.
      if (campgrounds.some((cg) => view.contains([cg.lat, cg.lon]))) return

      const zoom = map.getZoom()
      const scale = 2 ** zoom
      const center = map.project(map.getCenter(), zoom)
      const size = map.getSize()
      const reach = (Math.min(size.x, size.y) / 2) * REACH
      const { inside, nearest, distance } = locate(rings, center.divideBy(scale))
      const pixels = distance * scale
      if (inside || pixels <= reach + 1) return

      // Once per position, so a pan that maxBounds cuts short cannot loop.
      const position = `${Math.round(center.x)},${Math.round(center.y)},${zoom}`
      if (position === lastCorrected) return
      lastCorrected = position

      const step = nearest.multiplyBy(scale).subtract(center).multiplyBy(1 - (reach * 0.9) / pixels)
      correcting = true
      map.panTo(map.unproject(center.add(step), zoom), { animate: true, duration: 0.3 })
    }

    // A frame later, so Leaflet's own maxBounds correction goes first.
    function schedule() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(check)
    }

    // Capture phase, so a running correction is stopped before Leaflet records
    // where a new drag starts from.
    const container = map.getContainer()
    function press() {
      pressed = true
      cancelAnimationFrame(frame)
      if (correcting) {
        correcting = false
        map.stop()
      }
    }
    function release() {
      if (!pressed) return
      pressed = false
      schedule()
    }

    container.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    map.on('moveend', schedule)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      container.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      map.off('moveend', schedule)
    }
  }, [map, shape, campgrounds])

  return null
}
