import { useEffect, useState } from 'react'
import { fetchStatus } from '../api/client.js'

// When the daily sync last finished, from GET /api/status. Stays null if the
// request fails, so the badge simply does not render.
export function useSyncStatus() {
  const [status, setStatus] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchStatus()
      .then((s) => { if (!cancelled) setStatus(s) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  return status
}
