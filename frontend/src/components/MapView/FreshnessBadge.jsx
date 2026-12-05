import styles from './FreshnessBadge.module.css'

function timeAgo(isoString) {
  const then = new Date(isoString)
  const diffMs = Date.now() - then.getTime()
  const hours = Math.floor(diffMs / (1000 * 60 * 60))
  if (hours < 1) return 'less than 1h ago'
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

// `status` is the GET /api/status response. The state is always spelled out in
// text; the dot colour is only a hint.
export function FreshnessBadge({ status }) {
  if (!status) return null

  if (!status.last_sync_at) {
    return (
      <div className={`${styles.badge} ${styles.stale}`} role="status">
        <span className={styles.dot} aria-hidden="true" />
        <span>Data may be out of date</span>
      </div>
    )
  }

  const level = status.stale ? 'stale' : status.age_hours >= 12 ? 'aging' : 'fresh'
  return (
    <div
      className={`${styles.badge} ${styles[level]}`}
      role="status"
      title={`Last sync: ${new Date(status.last_sync_at).toLocaleString()}`}
    >
      <span className={styles.dot} aria-hidden="true" />
      <span>
        {status.stale
          ? `Data may be out of date (last updated ${timeAgo(status.last_sync_at)})`
          : `Data as of ${timeAgo(status.last_sync_at)}`}
      </span>
    </div>
  )
}
