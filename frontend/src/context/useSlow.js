import { useEffect, useState } from 'react'

// How long a request may take before we say the server is probably starting up.
const SLOW_AFTER_MS = 4000

/** True once `active` has stayed true for a few seconds. */
export function useSlow(active) {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [active])

  return active && slow
}
