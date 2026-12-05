/**
 * Region gating for the portfolio demo. Only the regions in ENABLED_REGIONS
 * can be opened from the home screen.
 */

export const DEMO_MODE = true

export const ENABLED_REGIONS = ['southeast']

export function isRegionEnabled(regionId) {
  if (!DEMO_MODE) return true
  return ENABLED_REGIONS.includes(regionId)
}
