import { useEffect, useState } from 'react'
import { campgroundMapQuery, fetchCampgroundMap } from '../api/client.js'

// One array, so that nothing downstream sees a change while there is no data.
const NONE = []

/**
 * Every campground in the region that matches the server filters.
 * `loaded` is true once this region has data; `loading` while any request for
 * the current filters is outstanding.
 */
export function useCampgrounds(region, filters) {
  // A string, so that changing dates (not sent to the server) does not refetch.
  const query = campgroundMapQuery(region, filters)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState({ campgrounds: [], region: null, key: null })
  const [failedKey, setFailedKey] = useState(null)
  const key = `${query}#${attempt}`

  useEffect(() => {
    let stale = false
    fetchCampgroundMap(query)
      .then((campgrounds) => {
        if (stale) return
        setFailedKey(null)
        setResult({ campgrounds, region, key })
      })
      .catch((err) => {
        console.error('fetchCampgroundMap failed:', err)
        if (!stale) setFailedKey(key)
      })
    return () => { stale = true }
  }, [query, region, key])

  const loaded = result.region === region
  const error = failedKey === key

  return {
    campgrounds: loaded ? result.campgrounds : NONE,
    loaded,
    loading: !error && result.key !== key,
    error,
    query,
    retry: () => setAttempt((n) => n + 1),
  }
}
