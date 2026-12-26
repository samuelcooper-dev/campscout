import { useApp } from '../../context/AppContext.jsx'
import { useRegions } from '../../context/useRegions.js'
import { useSlow } from '../../context/useSlow.js'
import { isRegionEnabled } from '../../config/demo.js'
import styles from './HomePageNew.module.css'

export function HomePageNew() {
  const { regions, loading, error, retry } = useRegions()
  const slow = useSlow(loading)
  const { setSelectedRegion } = useApp()

  return (
    <div className={styles.page}>
      <span className={styles.logo}>CampScout</span>

      <main className={styles.main}>
        <h1 className={styles.title}>Welcome</h1>
        <p className={styles.subtitle}>Select a region to begin</p>

        {loading && (
          <p className={styles.status} role="status">
            {slow ? 'Waking the server. The first visit can take up to a minute.' : 'Loading regions.'}
          </p>
        )}
        {error && (
          <>
            <p className={styles.status} role="alert">Regions could not be loaded.</p>
            <button className={styles.retry} onClick={retry} type="button">Retry</button>
          </>
        )}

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
