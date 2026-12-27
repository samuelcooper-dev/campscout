import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useApp } from './context/AppContext.jsx'
import { MapView } from './components/MapView/MapView.jsx'
import { SearchBar } from './components/SearchBar/SearchBar.jsx'
import { ErrorBoundary } from './components/shared/ErrorBoundary.jsx'
import { SearchResults } from './components/SearchResults/SearchResults.jsx'
import { useCampgrounds } from './hooks/useCampgrounds.js'
import { useSyncStatus } from './hooks/useSyncStatus.js'
import { ChevronIcon, FilterIcon } from './components/shared/Icons.jsx'
import { isRegionEnabled } from './config/demo.js'
import styles from './App.module.css'

// The filter panel carries the date picker, and the detail panel is not needed
// until a campground is chosen, so both load after the map.
const FilterPanel = lazy(() =>
  import('./components/FilterPanel/FilterPanelNew.jsx').then((m) => ({ default: m.FilterPanelNew }))
)
// Not lazy(): React holds back a lazy component's first appearance for a
// moment even when its code has already arrived, which delays the first click.
function useDetailPanel(wanted, selectedId) {
  const [Panel, setPanel] = useState(null)

  useEffect(() => {
    if (!wanted || Panel) return
    import('./components/DetailPanel/DetailPanelNew.jsx')
      .then((m) => setPanel(() => m.DetailPanelNew))
      .catch((err) => console.error('Detail panel failed to load:', err))
  }, [wanted, selectedId, Panel]) // selectedId: a later click tries again

  return Panel
}

function RegionSwitcher({ allRegions }) {
  const { selectedRegion, setSelectedRegion } = useApp()
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  // Only list regions that are enabled
  const enabledRegions = allRegions.filter((r) => isRegionEnabled(r.id))
  const current = enabledRegions.find((r) => r.id === selectedRegion)

  useEffect(() => {
    if (!open) return
    function onClickOutside(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    function onKeyDown(e) { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onClickOutside)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onClickOutside)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!enabledRegions.length) return null

  // With only one enabled region, show a plain label instead of a dropdown
  if (enabledRegions.length === 1) {
    return (
      <div className={styles.regionLabel}>
        <span>{current?.name ?? 'Region'}</span>
      </div>
    )
  }

  return (
    <div ref={ref} className={styles.regionSwitcher}>
      <button
        className={styles.regionBtn}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="listbox"
        type="button"
      >
        <span>{current?.name ?? 'Region'}</span>
        <span className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`}>
          <ChevronIcon direction="down" size={14} />
        </span>
      </button>

      {open && (
        <div className={styles.dropdown} role="listbox">
          {enabledRegions.map((r) => (
            <button
              key={r.id}
              className={`${styles.dropdownItem} ${r.id === selectedRegion ? styles.dropdownItemActive : ''}`}
              onClick={() => { setSelectedRegion(r.id); setOpen(false) }}
              role="option"
              aria-selected={r.id === selectedRegion}
              type="button"
            >
              <span>{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Dashboard({ allRegions }) {
  const [filterOpen, setFilterOpen] = useState(false)
  const { filters, selectedRegion, setSelectedRegion, selectedId } = useApp()
  const { campgrounds, loaded, loading, error, query, retry } = useCampgrounds(selectedRegion, filters)
  const syncStatus = useSyncStatus()
  const regionName = allRegions.find((r) => r.id === selectedRegion)?.name

  // Fetched once the map has data, so the first click does not wait.
  const DetailPanel = useDetailPanel(loaded || Boolean(selectedId), selectedId)

  // Close filter sheet when a campground is selected on mobile
  const prevSelectedId = useRef(null)
  useEffect(() => {
    if (selectedId && selectedId !== prevSelectedId.current) setFilterOpen(false)
    prevSelectedId.current = selectedId
  }, [selectedId])

  return (
    <div className={styles.layout}>
      <header className={styles.topBar}>
        <button className={styles.logo} onClick={() => setSelectedRegion(null)} type="button">
          CampScout
        </button>
        <span className={styles.navDivider} />
        <RegionSwitcher allRegions={allRegions} />
        <SearchBar />
        {loading && <span className={styles.loadingDot} title="Loading..." />}
      </header>

      <div className={styles.body}>
        <ErrorBoundary fallbackMessage="Unable to load filters. Please refresh the page.">
          <Suspense fallback={<div className={styles.filterPlaceholder} />}>
            <FilterPanel open={filterOpen} />
          </Suspense>
        </ErrorBoundary>
        <SearchResults campgrounds={campgrounds} loading={loading} failed={error} region={selectedRegion} />
        <ErrorBoundary fallbackMessage="Unable to load map. Please check your connection and refresh.">
          <MapView
            regionId={selectedRegion}
            regionName={regionName}
            campgrounds={campgrounds}
            loaded={loaded}
            error={error}
            onRetry={retry}
            syncStatus={syncStatus}
            fitKey={filters.search && !loading && !error ? query : null}
          />
        </ErrorBoundary>
        <ErrorBoundary fallbackMessage="Unable to load campground details.">
          {DetailPanel && <DetailPanel />}
        </ErrorBoundary>
      </div>

      {/* On a phone the detail panel is a bottom sheet; this would cover it. */}
      {!selectedId && (
        <button
          className={`${styles.filterFab} ${filterOpen ? styles.filterFabActive : ''}`}
          onClick={() => setFilterOpen((v) => !v)}
          type="button"
          aria-label="Toggle filters"
        >
          <FilterIcon size={18} />
          {filterOpen ? 'Close filters' : 'Filters'}
        </button>
      )}
    </div>
  )
}
