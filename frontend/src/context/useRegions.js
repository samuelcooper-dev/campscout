import { useEffect, useState } from 'react'
import { fetchRegions } from '../api/client.js'

/** The region list. fetchRegions() shares one request between all callers. */
export function useRegions() {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ regions: [], loading: true, error: false })

  useEffect(() => {
    let stale = false
    fetchRegions()
      .then((regions) => { if (!stale) setState({ regions, loading: false, error: false }) })
      .catch((err) => {
        console.error('fetchRegions failed:', err)
        if (!stale) setState({ regions: [], loading: false, error: true })
      })
    return () => { stale = true }
  }, [attempt])

  function retry() {
    setState({ regions: [], loading: true, error: false })
    setAttempt((n) => n + 1)
  }

  return { ...state, retry }
}
