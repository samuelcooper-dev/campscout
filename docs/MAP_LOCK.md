# Locked region map

The map is locked to the selected region. You can pan and zoom inside it, but you can't drag the region out of view or zoom out past the point where the whole region fits.

![Southeast lock](screenshots/map-lock.png)

The screenshot uses blank map tiles, because the e2e suite mocks the tile servers. Only the outline, mask and markers are real.

## How it works

Code is in `frontend/src/components/MapView/`.

- `regionShape.js` dissolves the member states from `us-states.geojson` into one outline with `@turf/union`. It builds the mask (world rectangle minus the outline) and the point-in-polygon check used for searches. The lock bounds are the region bbox extended by the outline bounds, plus 3% padding.
- `RegionLock` in `MapView.jsx` computes the fit zoom for those bounds, sets `minZoom` to it, and sets `maxBounds` with `maxBoundsViscosity: 1.0` and `bounceAtZoomLimits: false`. It re-fits on any container size change (window resize, rotation, filter panel, detail panel) using a `ResizeObserver`.
- A search that geocodes outside the outline (0.1 degree tolerance for coastal points) doesn't move the map. A notice reads "That location is outside the Southeast."

## Decision: state outline, not the bbox rectangle

TASKS.md said to build the real outline first and fall back to the bbox rectangle if it showed seams, performance problems or hidden markers. I checked 1440x900 and 390x844 by screenshot and all 7 viewports through the e2e suite:

- No seams between member states. The union is a single 24-part MultiPolygon, and the faint internal borders are drawn as a separate layer.
- Dissolving takes about 210 ms once per region load.
- Coastal and island markers stay unmasked because the mask is only applied outside the outline, and markers are not clipped by it.

So the outline stays. The bbox rectangle is still used as a fallback while the GeoJSON loads or if it fails to load.

## Bugs found while testing

- **Resize/rotate race.** `invalidateSize` fires `moveend`, and Leaflet answers by animating a pan against the old limits. That fought with `setView`. `RegionLock` now clears `maxBounds`, resizes, moves the view, and only then reapplies the limits.
- **North edge cut off.** `LatLngBounds.getCenter()` averages latitudes, which is wrong in Mercator. The full view is now centered in projected space.
- **Markers missing at fractional fit zoom.** The fit zoom is often fractional (5.5 at 1280x720, 4.5 at 390x844). `leaflet.markercluster` passes `map.getMinZoom()` unfloored to `_recursively`, so it started at level 4.5, skipped the top cluster level and drew nothing. `clusterZoomFix.js` floors the start level. The cluster group is also remounted when the fit level changes, since the plugin fixes its top level at creation. The remount is needed: without it the panels test fails at five viewports.

## Tests

`npm run test:e2e` runs `frontend/e2e/map-lock.spec.js` at 1920x1080, 1440x900, 1280x720, 1024x768, 768x1024, 390x844 and 2560x1080. Per viewport it checks the initial fit, drag clamping, zoom limits (wheel and control), panels, an outside-region search, and resize/rotate. The backend and tile servers are mocked. `window.__campscoutMap` is exposed in dev builds only.
