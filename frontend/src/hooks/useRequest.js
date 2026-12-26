import { useCallback, useEffect, useState } from 'react'

/**
 * Runs `request` (a memoised function returning a promise, or null) and only
 * ever reports the answer to the current one. A slow response for something the
 * user has moved away from is dropped, and old data is never returned for a new
 * request, not even for one frame.
 */
export function useRequest(request) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState({})

  useEffect(() => {
    if (!request) return
    let cancelled = false
    request().then(
      (data) => { if (!cancelled) setResult({ request, attempt, data }) },
      (error) => {
        console.error('request failed:', error)
        if (!cancelled) setResult({ request, attempt, error })
      },
    )
    return () => { cancelled = true }
  }, [request, attempt])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const current = Boolean(request) && result.request === request && result.attempt === attempt

  return {
    data: current ? result.data ?? null : null,
    error: current ? result.error ?? null : null,
    loading: Boolean(request) && !current,
    retry,
  }
}
