import { useEffect, useRef, useState } from 'react'
import { geocodeLocation, interpretSearch } from '../../api/client.js'
import { useApp } from '../../context/AppContext.jsx'
import { CloseIcon } from '../shared/Icons.jsx'
import { AMENITY_LABELS, TAG_FIELDS, capitalize, placeLabel } from '../../search/params.js'
import styles from './SearchBar.module.css'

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
  if (result.place) chips.push({ id: 'location', field: 'location', label: placeLabel(result.place) })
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
  // status: idle | loading | ready | error
  const [smart, setSmart] = useState({ status: 'idle', result: null, chips: [], message: '' })
  const { setSearchCenter, applySearch, filters } = useApp()
  const inputRef = useRef(null)
  const submittedRef = useRef(null)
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
    submittedRef.current = null
    clearTimeout(debounceRef.current)
    if (!val.trim()) dismissSmart()
    if (val.trim().length < 2) { setResults([]); setOpen(false); return }
    // 600ms debounce — Nominatim ToS requirement
    debounceRef.current = setTimeout(async () => {
      try {
        const data = await geocodeLocation(val)
        if (submittedRef.current === val) return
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
    if (!query.trim()) return inputRef.current.focus()

    clearTimeout(debounceRef.current)
    setOpen(false)
    setResults([])
    abortRef.current?.abort()
    const controller = new AbortController()
    submittedRef.current = query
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

  function setRadius(value) {
    setSmart((prev) => {
      const place = { ...prev.result.place, radius_miles: value }
      return {
        ...prev,
        result: { ...prev.result, place },
        chips: prev.chips.map((c) => (c.id === 'location' ? { ...c, label: placeLabel(place) } : c)),
      }
    })
  }

  function approve() {
    const place = smart.chips.some((c) => c.id === 'location') ? smart.result.place : null
    applySearch(filtersFromChips(smart.chips), place)
    dismissSmart()
  }

  function retype() {
    dismissSmart()
    inputRef.current.focus()
    inputRef.current.select()
  }

  const { status, result, chips, message } = smart
  const unsupported = result?.unsupported ?? []
  // A place that could not be used must not silently widen the search.
  const canApply = chips.length > 0 && !result?.place_error
  const radius = chips.some((c) => c.id === 'location') ? result.place.radius_miles : null

  return (
    <div className={styles.wrapper}>
      <form role="search" className={styles.form} onSubmit={handleSubmit}>
        <input
          ref={inputRef}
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
        <button type="submit" className={styles.submit}>Search</button>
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

          {status === 'ready' && (
            <>
              {chips.length > 0 && (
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
                        >
                          {chip.label}
                          <CloseIcon size={12} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {radius && (
                <label className={styles.text}>
                  Distance{' '}
                  <select className={styles.select} value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
                    {[...new Set([10, 25, 50, 100, radius])].sort((a, b) => a - b).map((miles) => (
                      <option key={miles} value={miles}>{miles} miles</option>
                    ))}
                  </select>
                </label>
              )}
              {result.place_error && <p className={styles.error} role="alert">{result.place_error}</p>}
              {unsupported.length > 0 && (
                <p className={styles.text}>
                  <span className={styles.label}>Not applied</span> {unsupported.join(', ')}
                </p>
              )}
              {result.clarification && <p className={styles.text}>{result.clarification}</p>}
              {!chips.length && !result.clarification && !result.place_error && (
                <p className={styles.text}>Nothing to search for. Try naming an amenity, a landscape or a place.</p>
              )}
              {canApply && (
                <p className={styles.text}>
                  Your selected filters{filters.availStart && filters.availEnd ? ' and dates' : ''} also apply.
                </p>
              )}
              <div className={styles.actions}>
                {canApply && (
                  <button type="button" className={styles.primary} onClick={approve}>Yes, show results</button>
                )}
                <button type="button" className={styles.secondary} onClick={retype}>No, I&apos;ll retype</button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}
