import { useMemo } from 'react'
import { fetchAvailability } from '../api/client.js'
import { toDay } from '../components/DetailPanel/dates.js'
import { useRequest } from './useRequest.js'

const BASE = import.meta.env.VITE_API_BASE_URL ?? ''

// The client formats dates with toISOString(). Noon UTC keeps the calendar day
// the user picked in every time zone.
const atNoonUtc = (day) => new Date(`${day}T12:00:00Z`)

/** `start` is the arrival date and `end` the departure date, as picked. */
export function useAvailability(id, start, end) {
  const from = start ? toDay(start) : null
  const to = end ? toDay(end) : null

  const request = useMemo(
    () => (id && from && to && to > from
      ? () => fetchAvailability(id, atNoonUtc(from), atNoonUtc(to))
      : null),
    [id, from, to],
  )

  return useRequest(request)
}

// Failing only means the date picker is not limited, so it stays quiet.
async function fetchSyncedWindow() {
  try {
    const res = await fetch(`${BASE}/api/campgrounds/availability-window`)
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/** Last date with availability data ('YYYY-MM-DD'), or null if not known. */
export function useSyncedThrough() {
  return useRequest(fetchSyncedWindow).data?.last_date ?? null
}
