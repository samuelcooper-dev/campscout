import { useEffect, useRef, useState } from 'react'
import { fetchCampgrounds } from '../api/client.js'
import { queryFor } from '../search/params.js'

const PAGE_SIZE = 200

export function useCampgrounds(bbox, filters, region) {
  const [data, setData] = useState({ campgrounds: [], loadedFor: null, failed: false })
  const [loading, setLoading] = useState(false)
  const timerRef = useRef(null)
  // A search covers the whole region, so moving the map does not change it.
  const area = filters.search ? null : bbox

  useEffect(() => {
    if (!area && !region) return
    clearTimeout(timerRef.current)
    let stale = false
    timerRef.current = setTimeout(async () => {
      setLoading(true)
      try {
        // The API returns at most PAGE_SIZE rows per request, so keep asking
        // until every matching campground has been loaded.
        let items = []
        while (true) {
          const page = await fetchCampgrounds({ bbox: area, region, ...queryFor(filters), limit: PAGE_SIZE, offset: items.length })
          if (stale) return
          const batch = page.items ?? []
          items = items.concat(batch)
          if (batch.length < PAGE_SIZE || items.length >= (page.total ?? 0)) break
        }
        setData({ campgrounds: items, loadedFor: filters, failed: false })
      } catch (err) {
        if (!stale) {
          console.error('fetchCampgrounds failed:', err)
          setData({ campgrounds: [], loadedFor: filters, failed: true })
        }
      } finally {
        if (!stale) setLoading(false)
      }
    }, 400)
    return () => {
      stale = true
      clearTimeout(timerRef.current)
    }
  }, [area, filters, region])

  return { ...data, loading }
}
