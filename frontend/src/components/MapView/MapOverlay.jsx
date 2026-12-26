import { useSlow } from '../../context/useSlow.js'
import styles from './MapOverlay.module.css'

// Covers the map until the markers are drawn, or says why they are not.
export function MapOverlay({ error, onRetry }) {
  const slow = useSlow(!error)

  return (
    <div className={styles.overlay} data-testid="map-overlay">
      <div className={styles.card}>
        {error ? (
          <>
            <div role="alert">
              <p className={styles.title}>Campgrounds could not be loaded</p>
              <p className={styles.detail}>Check your connection, then try again.</p>
            </div>
            <button className={styles.retry} onClick={onRetry} type="button">Retry</button>
          </>
        ) : (
          <div className={styles.progress} role="status">
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.title}>Loading campgrounds</p>
            {slow && (
              <p className={styles.detail}>Waking the server. The first visit can take up to a minute.</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
