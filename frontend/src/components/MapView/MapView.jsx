import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  MapContainer, TileLayer, Marker, Tooltip, Pane,
  LayersControl, GeoJSON, useMapEvents, useMap,
} from 'react-leaflet'
import { useApp } from '../../context/AppContext.jsx'
import { SE_FEATURES, FEATURE_CODES } from '../../data/seFeatures.js'
import { CampgroundMarkers } from './CampgroundMarkers.jsx'
import { FreshnessBadge } from './FreshnessBadge.jsx'
import { MapLegend } from './MapLegend.jsx'
import { MapOverlay } from './MapOverlay.jsx'
import { RegionContainment } from './RegionContainment.jsx'
import { isInsideShape, lockBoundsFor, useRegionShape } from './regionShape.js'
import styles from './MapView.module.css'

// Used only if the URL names a region we have no bounds for.
const DEFAULT_CENTER = [33.7490, -84.3880]
const DEFAULT_ZOOM = 7

// Feature marker (national forest / park)
function makeFeatureIcon(type) {
  const code = FEATURE_CODES[type] ?? ''
  const bg = type === 'np' ? '#4a6e3a' : type === 'nf' ? '#2e6b2e' : '#8b5e3c'
  return L.divIcon({
    html: `<div style="
      background:${bg};
      color:#e8dfc8;
      border:2px solid #2c1f0e;
      border-radius:50%;
      width:32px;height:32px;
      display:flex;align-items:center;justify-content:center;
      font-size:11px;font-weight:700;
    ">${code}</div>`,
    className: 'feature-marker',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  })
}

// Feature layer. Its own pane, below the marker pane, so these badges never
// cover campgrounds or clusters.
const FEATURES = SE_FEATURES.map((f) => ({ ...f, position: [f.lat, f.lon], icon: makeFeatureIcon(f.type) }))

const FeatureLayer = memo(function FeatureLayer({ minZoom = 7 }) {
  const map = useMap()
  const [zoom, setZoom] = useState(() => map.getZoom() ?? DEFAULT_ZOOM)
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) })

  return (
    <Pane name="features" style={{ zIndex: 450 }}>
      {zoom >= minZoom && FEATURES.map((f) => (
        <Marker key={f.id} position={f.position} icon={f.icon} pane="features">
          <Tooltip permanent={false} direction="top" offset={[0, -18]}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>{f.name}</span>
          </Tooltip>
        </Marker>
      ))}
    </Pane>
  )
})

// Region overlay
// Everything outside the region is covered by a flat neutral mask. The mask is
// the world rectangle minus the dissolved state outline, so it is one path with
// no seams between states. Markers sit in a higher pane and are never masked.
const MASK_STYLE = { stroke: false, fillColor: '#58584f', fillOpacity: 0.8 }
const INNER_BORDER_STYLE = { fill: false, color: '#3b2a14', weight: 1, opacity: 0.18 }
const OUTLINE_STYLE = { fill: false, color: '#3b2a14', weight: 2, opacity: 1 }

// Fallback when the outline cannot be loaded: mask outside the bounds.
function boundsMask(bounds) {
  const w = bounds.getWest()
  const s = bounds.getSouth()
  const e = bounds.getEast()
  const n = bounds.getNorth()
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
        [[w, s], [w, n], [e, n], [e, s], [w, s]],
      ],
    },
  }
}

function RegionOverlay({ regionId, bounds, shape, failed }) {
  if (shape) {
    return (
      <>
        <GeoJSON key={`${regionId}-mask`} data={shape.mask} style={MASK_STYLE} interactive={false} />
        <GeoJSON key={`${regionId}-inner`} data={shape.members} style={INNER_BORDER_STYLE} interactive={false} />
        <GeoJSON key={`${regionId}-outline`} data={shape.outline} style={OUTLINE_STYLE} interactive={false} />
      </>
    )
  }

  if (failed && bounds) {
    return (
      <GeoJSON
        key={`${regionId}-bounds-mask`}
        data={boundsMask(bounds)}
        style={MASK_STYLE}
        interactive={false}
      />
    )
  }

  return null
}

// Region lock
// Keeps the map inside `bounds`: maxBounds with full viscosity, and a minimum
// zoom equal to the zoom that fits the whole region in the current container.
// The container changes size on resize, rotation and when the filter or detail
// panel opens, so the fit is recomputed on every size change.
function RegionLock({ bounds, onFitLevel }) {
  const map = useMap()

  useEffect(() => {
    if (!bounds) return undefined
    let first = true

    function apply() {
      const size = map.getSize()
      if (!size.x || !size.y) return

      const prevMin = map.getMinZoom()
      const wasAtFullView = first || map.getZoom() <= prevMin + 0.01
      first = false

      // Drop the old limits while the size changes. With maxBounds set, Leaflet
      // reacts to the moveend from invalidateSize by starting an animated pan
      // against the old fit, which then fights the setView below.
      map.setMaxBounds(null)
      map.invalidateSize({ animate: false })
      map.setMinZoom(0) // getBoundsZoom is clamped by the current minZoom
      const fitZoom = map.getBoundsZoom(bounds, false)

      // Move the view first, then set the limits. setMaxBounds and setMinZoom
      // start their own animated pan and zoom if the view is outside the new
      // limits, so the view has to be inside them before they are applied.
      if (wasAtFullView) {
        // Center in projected space. bounds.getCenter() averages latitudes,
        // which is off from the visual center of a Mercator map.
        const nw = map.project(bounds.getNorthWest(), fitZoom)
        const se = map.project(bounds.getSouthEast(), fitZoom)
        const center = map.unproject(nw.add(se).divideBy(2), fitZoom)
        map.setView(center, fitZoom, { animate: false })
      } else {
        if (map.getZoom() < fitZoom) map.setZoom(fitZoom, { animate: false })
        map.panInsideBounds(bounds, { animate: false })
      }

      map.setMaxBounds(bounds)
      map.setMinZoom(fitZoom)
      onFitLevel(Math.floor(fitZoom))
    }

    apply()

    let frame = null
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(apply)
    })
    observer.observe(map.getContainer())

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [map, bounds, onFitLevel])

  return null
}

// Map helpers

// The legend, freshness badge and phone filter button sit above the attribution,
// which wraps to several lines on a narrow map. The height is set on the root
// element because the filter button is outside the map.
function AttributionSpace() {
  const map = useMap()
  useEffect(() => {
    const attribution = map.attributionControl?.getContainer()
    const root = document.documentElement
    if (!attribution) return undefined
    const observer = new ResizeObserver(() => {
      root.style.setProperty('--attribution-height', `${attribution.offsetHeight}px`)
    })
    observer.observe(attribution)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--attribution-height')
    }
  }, [map])
  return null
}

function MapRefSetter() {
  const map = useMap()
  const { mapRef } = useApp()
  useEffect(() => {
    mapRef.current = map
    // Tests read bounds and zoom from this handle. Dev builds only.
    if (import.meta.env.DEV) window.__campscoutMap = map
  }, [map, mapRef])
  return null
}

// Moves the map to a searched place, unless the place is outside the region.
function SearchCenterWatcher({ regionName, bounds, shape, onOutside }) {
  const map = useMap()
  const { searchCenter } = useApp()
  const handledRef = useRef(null)

  useEffect(() => {
    if (!searchCenter || handledRef.current === searchCenter) return
    handledRef.current = searchCenter

    const { lat, lon } = searchCenter
    let inside = true
    if (shape) inside = isInsideShape(shape, lat, lon)
    else if (bounds) inside = bounds.contains([lat, lon])

    if (!inside) {
      onOutside(regionName ?? 'region')
      return
    }
    map.flyTo([lat, lon], Math.max(10, map.getMinZoom()))
  }, [searchCenter, map, regionName, bounds, shape, onOutside])
  return null
}

// Show every search result, and go back to the whole region when the search ends.
function ResultsFitter({ fitKey, campgrounds, bounds }) {
  const map = useMap()
  const { filters } = useApp()
  const searching = Boolean(filters.search)
  const fittedRef = useRef(null)

  useEffect(() => {
    // Opening or closing the results panel resizes the map. Move only after
    // that has been handled, or it stops the animation partway.
    let move
    if (!searching) {
      if (fittedRef.current && bounds) {
        move = () => { fittedRef.current = null; map.flyToBounds(bounds) }
      }
    } else if (fitKey && fittedRef.current !== fitKey) {
      const points = campgrounds.map((cg) => [cg.lat, cg.lon])
      move = () => {
        fittedRef.current = fitKey
        if (points.length) map.flyToBounds(points, { padding: [40, 40], maxZoom: 11 })
        else if (bounds) map.flyToBounds(bounds)
      }
    }
    if (!move) return undefined
    const timer = setTimeout(move, 150)
    return () => clearTimeout(timer)
  }, [searching, fitKey, campgrounds, bounds, map])
  return null
}

// Main component
export function MapView({ regionId, regionName, campgrounds, loaded, error, onRetry, syncStatus, fitKey }) {
  const { selectedId, setSelectedId } = useApp()
  const lockBounds = useMemo(() => lockBoundsFor(regionId), [regionId])
  const { shape, failed } = useRegionShape(regionId)
  const [notice, setNotice] = useState('')
  const [fitLevel, setFitLevel] = useState(null)
  const [drawnRegion, setDrawnRegion] = useState(null)

  const showOutsideNotice = useCallback((name) => {
    setNotice(`That location is outside the ${name}.`)
  }, [])

  useEffect(() => {
    if (!notice) return undefined
    const timer = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  // The markers add themselves in effects that run before this one. Wait for
  // the frame that paints them before lifting the overlay.
  useEffect(() => {
    if (!loaded) return undefined
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setDrawnRegion(regionId))
    })
    return () => cancelAnimationFrame(frame)
  }, [loaded, regionId])

  // Created already fitted to the region, so no tiles are fetched for a view
  // that is about to be replaced. Only read when the map is first created.
  const initialView = lockBounds
    ? { bounds: lockBounds }
    : { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM }

  return (
    <div className={styles.mapWrapper}>
      <MapContainer
        {...initialView}
        className={styles.map}
        zoomControl={true}
        zoomSnap={0.25}
        trackResize={false}
        maxBoundsViscosity={1.0}
        bounceAtZoomLimits={false}
      >
        {/* Tile layers: OpenTopoMap default shows terrain, rivers, forests, roads */}
        <LayersControl position="topright">
          <LayersControl.BaseLayer checked name="Outdoor (Topo)">
            <TileLayer
              url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
              attribution='Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="http://viewfinderpanoramas.org">SRTM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)'
              maxZoom={17}
            />
          </LayersControl.BaseLayer>
          <LayersControl.BaseLayer name="Street">
            <TileLayer
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              maxZoom={19}
            />
          </LayersControl.BaseLayer>
        </LayersControl>

        <MapRefSetter />
        <AttributionSpace />
        <ResultsFitter fitKey={fitKey} campgrounds={campgrounds} bounds={lockBounds} />
        <RegionLock bounds={lockBounds} onFitLevel={setFitLevel} />
        <RegionContainment shape={shape} campgrounds={campgrounds} />
        <SearchCenterWatcher
          regionName={regionName}
          bounds={lockBounds}
          shape={shape}
          onOutside={showOutsideNotice}
        />

        <RegionOverlay regionId={regionId} bounds={lockBounds} shape={shape} failed={failed} />

        {/* National forests + parks feature markers */}
        <FeatureLayer minZoom={6} />

        {/* Campground cluster + tent markers */}
        <CampgroundMarkers
          campgrounds={campgrounds}
          selectedId={selectedId}
          onSelect={setSelectedId}
          fitLevel={fitLevel}
        />
      </MapContainer>

      <div className={styles.noticeSlot} role="status" aria-live="polite">
        {notice && <div className={styles.notice}>{notice}</div>}
      </div>

      <MapLegend />
      <FreshnessBadge status={syncStatus} />

      {(error || drawnRegion !== regionId) && <MapOverlay error={error} onRetry={onRetry} />}
    </div>
  )
}
