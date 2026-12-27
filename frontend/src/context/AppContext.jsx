import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { conditionsFor } from '../search/params.js'

const AppContext = createContext(null)

const defaultFilters = {
  has_electricity: false,
  has_showers: false,
  has_toilets: false,
  has_drinking_water: false,
  pets_allowed: false,
  wildlife_tags: [],
  terrain_tags: [],
  activity_tags: [],
  availStart: null,
  availEnd: null,
  // Set while a confirmed search is showing: { place, added }
  search: null,
}

function withoutSearch(filters) {
  if (!filters.search) return filters
  const next = { ...filters, search: null }
  for (const [key, value] of Object.entries(filters.search.added)) {
    next[key] = Array.isArray(value) ? next[key].filter((tag) => !value.includes(tag)) : false
  }
  return next
}

function getRegionFromUrl() {
  return new URLSearchParams(window.location.search).get('region') || null
}

function setRegionInUrl(regionId) {
  const params = new URLSearchParams(window.location.search)
  if (regionId) {
    params.set('region', regionId)
  } else {
    params.delete('region')
  }
  const newUrl = `${window.location.pathname}${params.toString() ? '?' + params.toString() : ''}`
  window.history.pushState({}, '', newUrl)
}

export function AppProvider({ children }) {
  const [selectedId, setSelectedId] = useState(null)
  const [filters, setRawFilters] = useState(defaultFilters)
  // A search with every condition switched off is over.
  function setFilters(update) {
    setRawFilters((prev) => {
      const next = typeof update === 'function' ? update(prev) : update
      return next.search && !conditionsFor(next).length ? { ...next, search: null } : next
    })
  }
  const [searchCenter, setSearchCenter] = useState(null)
  const [selectedRegion, setSelectedRegionState] = useState(getRegionFromUrl)
  // mapRef is set by MapView on mount so SearchBar can call flyTo
  const mapRef = useRef(null)

  // Sync region to URL whenever it changes
  function setSelectedRegion(regionId) {
    setSelectedRegionState(regionId)
    setRegionInUrl(regionId)
  }

  // Handle browser back/forward navigation
  useEffect(() => {
    function onPopState() {
      setSelectedRegionState(getRegionFromUrl())
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function setFilter(key, value) {
    setFilters((prev) => ({ ...prev, [key]: value }))
  }

  function toggleTag(listKey, tag) {
    setFilters((prev) => {
      const current = prev[listKey]
      const next = current.includes(tag)
        ? current.filter((t) => t !== tag)
        : [...current, tag]
      return { ...prev, [listKey]: next }
    })
  }

  // Add a confirmed search on top of the current filters and dates. What it
  // added is remembered so that clearing the search removes only that.
  function applySearch(next, place) {
    setFilters((prev) => {
      const base = withoutSearch(prev)
      const merged = { ...base }
      const added = {}
      for (const [key, value] of Object.entries(next)) {
        if (Array.isArray(value)) {
          added[key] = value.filter((tag) => !base[key].includes(tag))
          merged[key] = [...base[key], ...added[key]]
        } else if (!base[key]) {
          added[key] = value
          merged[key] = value
        }
      }
      return { ...merged, search: { place, added } }
    })
  }

  // Switch off one condition of the current search.
  function removeCondition(id) {
    setFilters((prev) => conditionsFor(prev).find((c) => c.id === id)?.without ?? prev)
  }

  function clearSearch() {
    setFilters(withoutSearch)
  }

  function clearFilters() {
    setFilters(defaultFilters)
  }

  return (
    <AppContext.Provider value={{
      selectedId, setSelectedId,
      filters, setFilter, toggleTag, applySearch, removeCondition, clearSearch, clearFilters,
      searchCenter, setSearchCenter,
      selectedRegion, setSelectedRegion,
      mapRef,
    }}>
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
