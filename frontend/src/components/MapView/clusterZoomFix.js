import L from 'leaflet'

// Leaflet.markercluster mostly floors map.getMinZoom(), but three calls in
// MarkerCluster pass it through unchanged (the start level of
// _recursivelyAddChildrenToMap, _recursivelyBecomeVisible and
// _recursivelyAnimateChildrenIn). With a fractional minZoom such as 5.5 the
// walk starts at level 4.5, skips the top cluster at level 4 where
// low-zoom markers live, and those markers are never drawn.
//
// The region lock sets a fractional minZoom (the zoom that fits the region),
// so floor the start level here, as the rest of the plugin does.
//
// Import this module after react-leaflet-cluster, which loads the plugin.
const proto = L.MarkerCluster?.prototype

if (proto && !proto.__fractionalZoomFix) {
  const recursively = proto._recursively
  proto._recursively = function (bounds, zoomLevelToStart, zoomLevelToStop, everyLevel, bottomLevel) {
    return recursively.call(this, bounds, Math.floor(zoomLevelToStart), zoomLevelToStop, everyLevel, bottomLevel)
  }
  proto.__fractionalZoomFix = true
}
