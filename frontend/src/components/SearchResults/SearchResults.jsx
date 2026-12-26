import { useEffect, useState } from 'react'
import { fetchCampgrounds } from '../../api/client.js'
import { useApp } from '../../context/AppContext.jsx'
import { conditionsFor, queryFor } from '../../search/params.js'
import styles from './SearchResults.module.css'

// What removing each condition would return, for a search that found nothing.
function Relax({ filters, region }) {
  const { applySearch, setFilter, clearSearch } = useApp()
  const [options, setOptions] = useState(null)

  useEffect(() => {
    let stale = false
    Promise.all(
      conditionsFor(filters).map(async (c) => {
        const page = await fetchCampgrounds({ region, ...queryFor(c.without), limit: 1 })
        return { ...c, total: page.total }
      })
    )
      .then((all) => { if (!stale) setOptions(all.filter((o) => o.total > 0)) })
      .catch(() => { if (!stale) setOptions([]) })
    return () => { stale = true }
  }, [filters, region])

  function drop({ id, without }) {
    if (id === 'place') return applySearch({}, null)
    if (id === 'dates') { setFilter('availStart', null); return setFilter('availEnd', null) }
    const [field] = id.split(':')
    setFilter(field, without[field])
  }

  if (!options) return <p className={styles.text}>Checking which condition to drop</p>
  if (!options.length) {
    return (
      <>
        <p className={styles.text}>Removing one condition is not enough.</p>
        <button type="button" className={styles.option} onClick={clearSearch}>Clear search</button>
      </>
    )
  }
  return options.map((o) => (
    <button key={o.id} type="button" className={styles.option} onClick={() => drop(o)}>
      Remove {o.label} ({o.total} found)
    </button>
  ))
}

export function SearchResults({ campgrounds, loadedFor, failed, region }) {
  const { filters, selectedId, setSelectedId, clearSearch } = useApp()
  if (!filters.search) return null

  const ready = loadedFor === filters
  const conditions = conditionsFor(filters)
  const count = campgrounds.length

  return (
    <section
      className={`${styles.panel} ${selectedId ? styles.behindDetail : ''}`}
      aria-label="Search results"
    >
      <header className={styles.header}>
        <h2 className={styles.title} aria-live="polite">
          {!ready ? 'Searching' : failed ? 'Search failed' : `${count} campground${count === 1 ? '' : 's'}`}
        </h2>
        <button type="button" className={styles.clear} onClick={clearSearch}>Clear search</button>
      </header>
      <p className={styles.conditions}>{conditions.map((c) => c.label).join(', ') || 'All campgrounds'}</p>

      {ready && failed && <p className={styles.text}>Could not load results. Check your connection and search again.</p>}
      {ready && !failed && count === 0 && (
        <div className={styles.empty}>
          <p className={styles.text}>No campgrounds match all of these.</p>
          <Relax filters={filters} region={region} />
        </div>
      )}
      {ready && count > 0 && (
        <ul className={styles.list}>
          {campgrounds.map((cg) => (
            <li key={cg.id}>
              <button
                type="button"
                className={styles.item}
                aria-current={cg.id === selectedId}
                onClick={() => setSelectedId(cg.id)}
              >
                <span>{cg.name}</span>
                {cg.state_code && <span className={styles.state}>{cg.state_code}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
