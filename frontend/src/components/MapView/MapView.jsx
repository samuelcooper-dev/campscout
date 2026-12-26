import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import {
  MapContainer, TileLayer, Marker, Tooltip,
  LayersControl, GeoJSON, useMapEvents, useMap,
} from 'react-leaflet'
import MarkerClusterGroup from 'react-leaflet-cluster'
import './clusterZoomFix.js'
import { useApp } from '../../context/AppContext.jsx'
import { primaryWildlifeGroup, getWildlifeIconInner } from '../../emblems/wildlifeEmblems.js'
import { primaryTerrainColor } from '../../emblems/terrainColors.js'
import { SE_FEATURES, FEATURE_CODES } from '../../data/seFeatures.js'
import { FreshnessBadge } from './FreshnessBadge.jsx'
import { MapLegend } from './MapLegend.jsx'
import { isInsideBbox, isInsideShape, lockBoundsFor, useRegionShape } from './regionShape.js'
import styles from './MapView.module.css'

// Default center (Atlanta), replaced when a region is selected
const DEFAULT_CENTER = [33.7490, -84.3880]
const DEFAULT_ZOOM = 7

// Campground marker (single SVG, no overflow issues)
function makeCampgroundSVG(fill, terrainColor, wildlifeIconInner, opacity = 1) {
  const ring = terrainColor
    ? `<circle cx="16" cy="18" r="17" fill="none" stroke="${terrainColor}" stroke-width="3.5" opacity="${opacity * 0.88}"/>`
    : ''

  const badge = wildlifeIconInner
    ? `<circle cx="33" cy="-6" r="9" fill="#2c1f0e" stroke="#c8a870" stroke-width="1.4" opacity="${opacity}"/>
       <g transform="translate(33,-6) scale(0.58) translate(-12,-12)" fill="#e09050" opacity="${opacity}">${wildlifeIconInner}</g>`
    : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -14 44 52" width="44" height="52" opacity="${opacity}">
    ${ring}
    <polygon points="16,2 30,28 2,28" fill="${fill}" stroke="#2c1f0e" stroke-width="1.6" stroke-linejoin="round"/>
    <line x1="2" y1="28" x2="30" y2="28" stroke="#2c1f0e" stroke-width="2"/>
    <path d="M10,28 Q16,20 22,28" fill="rgba(44,31,14,0.72)"/>
    ${badge}
  </svg>`
}

function makeCampgroundIcon(cg, isSelected) {
  const fill = isSelected ? '#2e6b2e' : '#5a5a5a'
  const opacity = isSelected ? 1.0 : 0.4 // unselected markers are faded
  const terrainColor = primaryTerrainColor(cg.terrain_tags)
  const wildlifeGroup = primaryWildlifeGroup(cg.wildlife_tags)
  const wildlifeInner = wildlifeGroup ? getWildlifeIconInner(wildlifeGroup) : null

  return L.divIcon({
    html: makeCampgroundSVG(fill, terrainColor, wildlifeInner, opacity),
    className: 'campground-marker',
    iconSize: [44, 52],
    iconAnchor: [22, 48],
    popupAnchor: [0, -48],
  })
}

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

// Feature layer
function FeatureLayer({ minZoom = 7 }) {
  const [zoom, setZoom] = useState(DEFAULT_ZOOM)
  useMapEvents({ zoomend: (e) => setZoom(e.target.getZoom()) })
  if (zoom < minZoom) return null

  return SE_FEATURES.map((f) => (
    <Marker
      key={f.id}
      position={[f.lat, f.lon]}
      icon={makeFeatureIcon(f.type)}
    >
      <Tooltip permanent={false} direction="top" offset={[0, -18]}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>{f.name}</span>
      </Tooltip>
    </Marker>
  ))
}

// Region overlay
// Everything outside the region is covered by a flat neutral mask. The mask is
// the world rectangle minus the dissolved state outline, so it is one path with
// no seams between states. Markers sit in a higher pane and are never masked.
const MASK_STYLE = { stroke: false, fillColor: '#58584f', fillOpacity: 0.8 }
const INNER_BORDER_STYLE = { fill: false, color: '#3b2a14', weight: 1, opacity: 0.18 }
const OUTLINE_STYLE = { fill: false, color: '#3b2a14', weight: 2, opacity: 1 }

// Fallback when the state boundaries cannot be loaded: mask the bounding box.
function bboxMask(bbox) {
  const { min_lat, min_lon, max_lat, max_lon } = bbox
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
        [[min_lon, min_lat], [min_lon, max_lat], [max_lon, max_lat], [max_lon, min_lat], [min_lon, min_lat]],
      ],
    },
  }
}

function RegionOverlay({ regionData, shape, failed }) {
  if (!regionData?.bbox) return null

  if (shape) {
    return (
      <>
        <GeoJSON key={`${regionData.id}-mask`} data={shape.mask} style={MASK_STYLE} interactive={false} />
        <GeoJSON key={`${regionData.id}-inner`} data={shape.members} style={INNER_BORDER_STYLE} interactive={false} />
        <GeoJSON key={`${regionData.id}-outline`} data={shape.outline} style={OUTLINE_STYLE} interactive={false} />
      </>
    )
  }

  if (failed) {
    return (
      <GeoJSON
        key={`${regionData.id}-bbox-mask`}
        data={bboxMask(regionData.bbox)}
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
function BboxTracker({ onBboxChange }) {
  const map = useMap()
  const firedRef = useRef(false)

  useEffect(() => {
    if (firedRef.current) return
    firedRef.current = true
    const b = map.getBounds()
    onBboxChange([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','))
  }, [map, onBboxChange])

  useMapEvents({
    moveend(e) {
      const b = e.target.getBounds()
      onBboxChange([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','))
    },
  })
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
function SearchCenterWatcher({ regionData, shape, onOutside }) {
  const map = useMap()
  const { searchCenter } = useApp()
  const handledRef = useRef(null)

  useEffect(() => {
    if (!searchCenter || handledRef.current === searchCenter) return
    handledRef.current = searchCenter

    const { lat, lon } = searchCenter
    let inside = true
    if (shape) inside = isInsideShape(shape, lat, lon)
    else if (regionData?.bbox) inside = isInsideBbox(regionData.bbox, lat, lon)

    if (!inside) {
      onOutside(regionData?.name ?? 'region')
      return
    }
    map.flyTo([lat, lon], Math.max(10, map.getMinZoom()))
  }, [searchCenter, map, regionData, shape, onOutside])
  return null
}

// Show every search result once they arrive.
function ResultsFitter({ fitTo, campgrounds }) {
  const map = useMap()
  const fittedRef = useRef(null)

  useEffect(() => {
    if (!fitTo || fittedRef.current === fitTo) return
    fittedRef.current = fitTo
    const points = campgrounds
      .filter((cg) => cg.location?.lat != null && cg.location?.lon != null)
      .map((cg) => [cg.location.lat, cg.location.lon])
    if (points.length) map.flyToBounds(points, { padding: [40, 40], maxZoom: 11 })
  }, [fitTo, campgrounds, map])
  return null
}

// Main component
export function MapView({ campgrounds, syncStatus, onBboxChange, regionData, fitTo }) {
  const { selectedId, setSelectedId } = useApp()
  const { shape, ready, failed } = useRegionShape(regionData)
  const [notice, setNotice] = useState('')
  // The cluster plugin fixes its top level from the map's minZoom when the
  // group is created. The lock raises or lowers minZoom afterwards (and again on
  // resize), so the group is remounted whenever the whole-number fit level moves.
  const [fitLevel, setFitLevel] = useState(null)

  const lockBounds = useMemo(
    () => (ready ? lockBoundsFor(regionData, shape) : null),
    [ready, regionData, shape]
  )

  const showOutsideNotice = useCallback((regionName) => {
    setNotice(`That location is outside the ${regionName}.`)
  }, [])

  useEffect(() => {
    if (!notice) return undefined
    const timer = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  const validCampgrounds = campgrounds.filter(
    (cg) => cg.location?.lat != null && cg.location?.lon != null
  )

  return (
    <div className={styles.mapWrapper}>
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={DEFAULT_ZOOM}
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

        <BboxTracker onBboxChange={onBboxChange} />
        <MapRefSetter />
        <ResultsFitter fitTo={fitTo} campgrounds={campgrounds} />
        <RegionLock bounds={lockBounds} onFitLevel={setFitLevel} />
        <SearchCenterWatcher
          regionData={regionData}
          shape={shape}
          onOutside={showOutsideNotice}
        />

        <RegionOverlay regionData={regionData} shape={shape} failed={failed} />

        {/* National forests + parks feature markers */}
        <FeatureLayer minZoom={6} />

        {/* Campground cluster + tent markers */}
        <MarkerClusterGroup
          key={`clusters-${fitLevel}`}
          chunkedLoading
          iconCreateFunction={(cluster) => L.divIcon({
            html: `<div class="${styles.cluster}">${cluster.getChildCount()}</div>`,
            className: '',
            iconSize: [36, 36],
          })}
        >
          {validCampgrounds.map((cg) => (
            <Marker
              key={cg.id}
              position={[cg.location.lat, cg.location.lon]}
              icon={makeCampgroundIcon(cg, cg.id === selectedId)}
              eventHandlers={{ click: () => setSelectedId(cg.id) }}
              title={cg.name}
            >
              <Tooltip direction="top" offset={[0, -50]} opacity={0.95}>
                {cg.name}
              </Tooltip>
            </Marker>
          ))}
        </MarkerClusterGroup>
      </MapContainer>

      <div className={styles.noticeSlot} role="status" aria-live="polite">
        {notice && <div className={styles.notice}>{notice}</div>}
      </div>

      <MapLegend />
      <FreshnessBadge status={syncStatus} />
    </div>
  )
}
