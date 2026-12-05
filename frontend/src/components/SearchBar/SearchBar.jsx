import { useEffect, useRef, useState } from 'react'
import { geocodeLocation, interpretSearch } from '../../api/client.js'
import { useApp } from '../../context/AppContext.jsx'
import { CloseIcon } from '../shared/Icons.jsx'
import styles from './SearchBar.module.css'

const AMENITY_LABELS = {
  has_electricity: 'Electricity',
  has_showers: 'Showers',
  has_toilets: 'Toilets',
  has_drinking_water: 'Drinking water',
  pets_allowed: 'Pets allowed',
}
const TAG_FIELDS = ['wildlife_tags', 'terrain_tags', 'activity_tags']
const MIN_WORDS_FOR_SMART_SEARCH = 3

function wordCount(text) {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// One chip per filter the server understood, plus one for the place.
function buildChips(result) {
  const chips = []
  for (const [field, label] of Object.entries(AMENITY_LABELS)) {
    if (result.filters[field]) chips.push({ id: field, field, label })
  }
  for (const field of TAG_FIELDS) {
    for (const tag of result.filters[field] ?? []) {
      chips.push({ id: `${field}:${tag}`, field, tag, label: capitalize(tag) })
    }
  }
  if (result.location_text) {
    chips.push({ id: 'location', field: 'location', label: `Near ${result.location_text}` })
  }
  return chips
}

function filtersFromChips(chips) {
  const next = {}
  for (const chip of chips) {
    if (chip.field in AMENITY_LABELS) {
      next[chip.field] = true
    } else if (chip.tag) {
      next[chip.field] = [...(next[chip.field] ?? []), chip.tag]
    }
  }
  return next
}

export function SearchBar() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [open, setOpen] = useState(false)
  // status: idle | loading | ready | error | locating | applied
  const [smart, setSmart] = useState({ status: 'idle', result: null, chips: [], message: '' })
  const { setSearchCenter, applyFilters } = useApp()
  const debounceRef = useRef(null)
  const abortRef = useRef(null)

  useEffect(() => () => {
    clearTimeout(debounceRef.current)
    abortRef.current?.abort()
  }, [])

  function dismissSmart() {
    abortRef.current?.abort()
    setSmart({ status: 'idle', result: null, chips: [], message: '' })
  }

  function handleChange(e) {
    const val = e.target.value
    setQuery(val)
    clearTimeout(debounceRef.current)
    if (!val.trim()) dismissSmart()
    if (val.trim().length < 2) { setResults([]); setOpen(false); return }
    // 600ms debounce — Nominatim ToS requirement
    debounceRef.current = setTimeout(async () => {
      try {
        const data = await geocodeLocation(val)
        setResults(data)
        setOpen(data.length > 0)
      } catch {
        setResults([])
      }
    }, 600)
  }

  function selectResult(item) {
    setQuery(item.display_name)
    setOpen(false)
    setResults([])
    dismissSmart()
    setSearchCenter({ lat: parseFloat(item.lat), lon: parseFloat(item.lon), label: item.display_name })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (wordCount(query) < MIN_WORDS_FOR_SMART_SEARCH) return

    clearTimeout(debounceRef.current)
    setOpen(false)
    setResults([])
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setSmart({ status: 'loading', result: null, chips: [], message: '' })
    try {
      const result = await interpretSearch(query.trim(), controller.signal)
      setSmart({ status: 'ready', result, chips: buildChips(result), message: '' })
    } catch (err) {
      if (err.name === 'AbortError') return
      setSmart({ status: 'error', result: null, chips: [], message: err.message })
    }
  }

  function removeChip(id) {
    setSmart((prev) => ({ ...prev, chips: prev.chips.filter((c) => c.id !== id) }))
  }

  async function applyInterpretation() {
    const location = smart.chips.find((c) => c.id === 'location') ? smart.result.location_text : null
    applyFilters(filtersFromChips(smart.chips))
    if (!location) { dismissSmart(); return }

    setSmart((prev) => ({ ...prev, status: 'locating' }))
    try {
      const places = await geocodeLocation(location)
      if (places.length === 0) throw new Error('no match')
      const place = places[0]
      setSearchCenter({ lat: parseFloat(place.lat), lon: parseFloat(place.lon), label: place.display_name })
      dismissSmart()
    } catch {
      setSmart((prev) => ({
        ...prev,
        status: 'applied',
        message: `Filters applied. We could not find "${location}" on the map.`,
      }))
    }
  }

  const { status, result, chips, message } = smart
  const unsupported = result?.unsupported ?? []
  const canApply = chips.length > 0

  return (
    <div className={styles.wrapper}>
      <form role="search" onSubmit={handleSubmit}>
        <input
          className={styles.input}
          type="text"
          placeholder="Search a place, or describe what you want"
          aria-label="Search a place, or describe what you want"
          value={query}
          maxLength={300}
          onChange={handleChange}
          onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); dismissSmart() } }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onFocus={() => results.length > 0 && setOpen(true)}
        />
      </form>

      {open && (
        <ul className={styles.dropdown}>
          {results.map((r, i) => (
            <li key={i} className={styles.item} onMouseDown={() => selectResult(r)}>
              {r.display_name}
            </li>
          ))}
        </ul>
      )}

      {status !== 'idle' && (
        <section className={styles.panel} aria-label="Smart search">
          {status === 'loading' && <p className={styles.text} role="status">Reading your request</p>}

          {status === 'error' && (
            <>
              <p className={styles.error} role="alert">{message}</p>
              <div className={styles.actions}>
                <button type="button" className={styles.secondary} onClick={dismissSmart}>Close</button>
              </div>
            </>
          )}

          {(status === 'ready' || status === 'locating') && (
            <>
              {canApply && (
                <>
                  <p className={styles.label}>Interpreted as</p>
                  <ul className={styles.chips}>
                    {chips.map((chip) => (
                      <li key={chip.id}>
                        <button
                          type="button"
                          className={styles.chip}
                          aria-label={`Remove ${chip.label}`}
                          onClick={() => removeChip(chip.id)}
                          disabled={status === 'locating'}
                        >
                          {chip.label}
                          <CloseIcon size={12} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {unsupported.length > 0 && (
                <p className={styles.text}>
                  <span className={styles.label}>Not applied</span> {unsupported.join(', ')}
                </p>
              )}
              {result.clarification && <p className={styles.text}>{result.clarification}</p>}
              {!canApply && !result.clarification && (
                <p className={styles.text}>Nothing to apply. Try naming an amenity, a landscape or a place.</p>
              )}
              <div className={styles.actions}>
                {canApply && (
                  <button
                    type="button"
                    className={styles.primary}
                    onClick={applyInterpretation}
                    disabled={status === 'locating'}
                  >
                    {status === 'locating' ? 'Finding place' : 'Apply'}
                  </button>
                )}
                <button type="button" className={styles.secondary} onClick={dismissSmart}>
                  {canApply ? 'Cancel' : 'Close'}
                </button>
              </div>
            </>
          )}

          {status === 'applied' && (
            <>
              <p className={styles.text} role="status">{message}</p>
              <div className={styles.actions}>
                <button type="button" className={styles.secondary} onClick={dismissSmart}>Close</button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}
