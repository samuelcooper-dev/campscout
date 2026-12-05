import { useEffect, useState } from 'react'
import { fetchRegions } from '../../api/client.js'
import { useApp } from '../../context/AppContext.jsx'
import { isRegionEnabled } from '../../config/demo.js'
import styles from './HomePageNew.module.css'

export function HomePageNew() {
  const [regions, setRegions] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const { setSelectedRegion } = useApp()

  useEffect(() => {
    fetchRegions()
      .then(setRegions)
      .catch(() => setError(true))
      .finally(() => setLoading(false))
  }, [])

  return (
    <div className={styles.page}>
      <span className={styles.logo}>CampScout</span>

      <main className={styles.main}>
        <h1 className={styles.title}>Welcome</h1>
        <p className={styles.subtitle}>Select a region to begin</p>

        {loading && <p className={styles.status}>Loading regions.</p>}
        {error && <p className={styles.status}>Regions could not be loaded. Refresh the page to try again.</p>}

        {!loading && !error && (
          <div className={styles.regionGrid}>
            {regions.map((r) => {
              const enabled = isRegionEnabled(r.id)
              return (
                <button
                  key={r.id}
                  className={styles.regionCard}
                  onClick={enabled ? () => setSelectedRegion(r.id) : undefined}
                  disabled={!enabled}
                  type="button"
                >
                  <h2 className={styles.regionName}>{r.name}</h2>
                  <p className={styles.regionStates}>
                    {r.states.slice(0, 3).join(', ')}
                    {r.states.length > 3 ? ` +${r.states.length - 3}` : ''}
                  </p>
                  {enabled && (
                    <p className={styles.regionCount}>
                      {r.campground_count.toLocaleString()} campgrounds
                    </p>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </main>
    </div>
  )
}
