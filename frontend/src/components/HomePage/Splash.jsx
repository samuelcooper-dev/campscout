// The same splash as index.html (which owns the styles), shown again while the
// map code is downloading so the screen never goes blank.
export function Splash() {
  return (
    <div className="splash" role="status">
      <p className="splash-name">CampScout</p>
      <div className="splash-spinner" aria-hidden="true" />
      <p>Loading the map</p>
    </div>
  )
}
