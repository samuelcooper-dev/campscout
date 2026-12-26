# Locked region map

The map is locked to the selected region. You can pan and zoom inside it, but you can't drag the region out of view or zoom out past the point where the whole region fits.

![Southeast lock](screenshots/map-lock.png)

The screenshot uses blank map tiles, because the e2e suite mocks the tile servers. Only the outline, mask and markers are real.

## How it works

Code is in `frontend/src/components/MapView/`.

- `frontend/scripts/build-region-outlines.mjs` dissolves each region's states into one outline ahead of time (`npm run build:regions`). It writes `src/data/regionBounds.json` (bounds of every region, bundled with the map) and `src/data/regions/<id>.json` (outline and state borders, downloaded only for the region being viewed). The browser no longer downloads `us-states.geojson` or runs Turf.
- `regionShape.js` gives the lock bounds (the outline bounds plus 3% padding), builds the mask (world rectangle minus the outline) and does the point-in-region check used for searches. The bounds are available at once, so the map is created already fitted and fetches no tiles for a view it is about to replace.
- `RegionLock` in `MapView.jsx` computes the fit zoom for those bounds, sets `minZoom` to it, and sets `maxBounds` with `maxBoundsViscosity: 1.0` and `bounceAtZoomLimits: false`. It re-fits on any container size change (window resize, rotation, filter panel, detail panel) using a `ResizeObserver`.
- `RegionContainment.jsx` handles what `maxBounds` cannot. The bounds are a rectangle and a region is not, so a corner of the rectangle can be open water or another state. After each move, if no part of the region is near the middle of the screen and no campground is in view, the map pans back. Islands under about 200 km² are not pulled to. It does nothing while the map is being held, because moving it mid-drag broke the `maxBounds` limits.
- A search that geocodes outside the outline (0.1 degree tolerance for coastal points) doesn't move the map. A notice reads "That location is outside the Southeast."

## Decision: state outline, not the bbox rectangle

The mask and the lock use the real outline. There are no seams between member states, the faint internal borders are a separate layer, and coastal and island markers stay visible because markers are not clipped by the mask. The outline is simplified to about 500 m (22.5 KB gzipped for the Southeast). If it fails to load, everything outside the lock bounds is masked instead.

The database `bbox` of a region is no longer used for the lock. Its 1.5 degree padding let the view reach a long way from the region.

## Bugs found while testing

- **Resize/rotate race.** `invalidateSize` fires `moveend`, and Leaflet answers by animating a pan against the old limits. That fought with `setView`. `RegionLock` now clears `maxBounds`, resizes, moves the view, and only then reapplies the limits.
- **North edge cut off.** `LatLngBounds.getCenter()` averages latitudes, which is wrong in Mercator. The full view is now centered in projected space.
- **Markers missing at fractional fit zoom.** The fit zoom is often fractional (5.5 at 1280x720, 4.5 at 390x844). `leaflet.markercluster` passes `map.getMinZoom()` unfloored to `_recursively`, so it started at level 4.5, skipped the top cluster level and drew nothing. `clusterZoomFix.js` floors the start level. The cluster group is also remounted when the fit level changes, since the plugin fixes its top level at creation. The remount is needed: without it the panels test fails at five viewports.

## Tests

`npm run test:e2e` runs `frontend/e2e/map-lock.spec.js` and `containment.spec.js` at 1920x1080, 1440x900, 1280x720, 1024x768, 768x1024, 390x844 and 2560x1080. Per viewport `map-lock.spec.js` checks the initial fit, drag clamping, zoom limits (wheel and control), panels, an outside-region search, and resize/rotate. `containment.spec.js` moves to every corner and edge at several zooms and drags into the Gulf, then checks against the state polygons that part of the region is on screen. The backend and tile servers are mocked. `window.__campscoutMap` is exposed in dev builds only.
