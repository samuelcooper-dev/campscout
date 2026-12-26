import { useEffect, useRef, useState } from 'react'
import { AppProvider, useApp } from './context/AppContext.jsx'
import { MapView } from './components/MapView/MapView.jsx'
import { SearchBar } from './components/SearchBar/SearchBar.jsx'
import { FilterPanelNew as FilterPanel } from './components/FilterPanel/FilterPanelNew.jsx'
import { DetailPanelNew as DetailPanel } from './components/DetailPanel/DetailPanelNew.jsx'
import { HomePageNew as HomePage } from './components/HomePage/HomePageNew.jsx'
import { ErrorBoundary } from './components/shared/ErrorBoundary.jsx'
import { SearchResults } from './components/SearchResults/SearchResults.jsx'
import { useCampgrounds } from './hooks/useCampgrounds.js'
import { useSyncStatus } from './hooks/useSyncStatus.js'
import { ChevronIcon, FilterIcon } from './components/shared/Icons.jsx'
import { fetchRegions } from './api/client.js'
import { isRegionEnabled } from './config/demo.js'
import styles from './App.module.css'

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

function Dashboard({ regionData, allRegions }) {
  const [bbox, setBbox] = useState(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const { filters, selectedRegion, setSelectedRegion, selectedId } = useApp()
  const { campgrounds, loading, loadedFor, failed } = useCampgrounds(bbox, filters, selectedRegion)
  const syncStatus = useSyncStatus()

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
          <FilterPanel open={filterOpen} />
        </ErrorBoundary>
        <SearchResults campgrounds={campgrounds} loadedFor={loadedFor} failed={failed} region={selectedRegion} />
        <ErrorBoundary fallbackMessage="Unable to load map. Please check your connection and refresh.">
          <MapView
            campgrounds={campgrounds}
            syncStatus={syncStatus}
            onBboxChange={setBbox}
            regionData={regionData}
            fitTo={filters.search && loadedFor === filters ? loadedFor : null}
          />
        </ErrorBoundary>
        <ErrorBoundary fallbackMessage="Unable to load campground details.">
          <DetailPanel />
        </ErrorBoundary>
      </div>

      <button
        className={`${styles.filterFab} ${filterOpen ? styles.filterFabActive : ''}`}
        onClick={() => setFilterOpen((v) => !v)}
        type="button"
        aria-label="Toggle filters"
      >
        <FilterIcon size={18} />
        {filterOpen ? 'Close filters' : 'Filters'}
      </button>
    </div>
  )
}

function AppInner() {
  const { selectedRegion } = useApp()
  const [allRegions, setAllRegions] = useState([])

  useEffect(() => {
    fetchRegions()
      .then(setAllRegions)
      .catch((err) => console.error('fetchRegions failed:', err))
  }, [])

  const regionData = allRegions.find((r) => r.id === selectedRegion) ?? null

  if (!selectedRegion) {
    return <HomePage />
  }

  return <Dashboard regionData={regionData} allRegions={allRegions} />
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AppInner />
      </AppProvider>
    </ErrorBoundary>
  )
}
