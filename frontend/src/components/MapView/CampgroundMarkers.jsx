import { memo, useMemo } from 'react'
import L from 'leaflet'
import { Marker, Tooltip } from 'react-leaflet'
import MarkerClusterGroup from 'react-leaflet-cluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import './clusterZoomFix.js'
import { primaryWildlifeGroup, getWildlifeIconInner } from '../../emblems/wildlifeEmblems.js'
import { primaryTerrainColor } from '../../emblems/terrainColors.js'
import styles from './MapView.module.css'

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

// Campgrounds that look the same share one icon.
const icons = new Map()

function campgroundIcon(terrainColor, wildlifeGroup, isSelected) {
  const key = `${terrainColor}|${wildlifeGroup}|${isSelected}`
  let icon = icons.get(key)
  if (!icon) {
    const fill = isSelected ? '#2e6b2e' : '#5a5a5a'
    const opacity = isSelected ? 1.0 : 0.4 // unselected markers are faded
    const inner = wildlifeGroup ? getWildlifeIconInner(wildlifeGroup) : null
    icon = L.divIcon({
      html: makeCampgroundSVG(fill, terrainColor, inner, opacity),
      className: 'campground-marker',
      iconSize: [44, 52],
      iconAnchor: [22, 48],
      popupAnchor: [0, -48],
    })
    icons.set(key, icon)
  }
  return icon
}

const CampgroundMarker = memo(function CampgroundMarker({ campground, selected, onSelect }) {
  const { id, name, lat, lon, terrain_tags: terrain, wildlife_tags: wildlife } = campground
  const position = useMemo(() => [lat, lon], [lat, lon])
  const handlers = useMemo(() => ({ click: () => onSelect(id) }), [id, onSelect])

  return (
    <Marker
      position={position}
      icon={campgroundIcon(primaryTerrainColor(terrain), primaryWildlifeGroup(wildlife), selected)}
      eventHandlers={handlers}
      title={name}
    >
      <Tooltip direction="top" offset={[0, -50]} opacity={0.95}>
        {name}
      </Tooltip>
    </Marker>
  )
})

const clusterIcon = (cluster) => L.divIcon({
  html: `<div class="${styles.cluster}">${cluster.getChildCount()}</div>`,
  className: '',
  iconSize: [36, 36],
})

// The cluster plugin fixes its top level from the map's minZoom when the group
// is created, so the group is remounted whenever the whole-number fit level moves.
export const CampgroundMarkers = memo(function CampgroundMarkers({ campgrounds, selectedId, onSelect, fitLevel }) {
  return (
    <MarkerClusterGroup key={`clusters-${fitLevel}`} chunkedLoading iconCreateFunction={clusterIcon}>
      {campgrounds.map((cg) => (
        <CampgroundMarker key={cg.id} campground={cg} selected={cg.id === selectedId} onSelect={onSelect} />
      ))}
    </MarkerClusterGroup>
  )
})
