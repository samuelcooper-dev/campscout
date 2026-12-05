import { useEffect, useRef, useState } from 'react'
import { fetchCampgrounds } from '../api/client.js'

const PAGE_SIZE = 200

export function useCampgrounds(bbox, filters, region) {
  const [campgrounds, setCampgrounds] = useState([])
  const [dataAsOf, setDataAsOf] = useState(null)
  const [loading, setLoading] = useState(false)
  const timerRef = useRef(null)

  useEffect(() => {
    if (!bbox && !region) return
    clearTimeout(timerRef.current)
    let stale = false
    timerRef.current = setTimeout(async () => {
      setLoading(true)
      try {
        // The API returns at most PAGE_SIZE rows per request, so keep asking
        // until every matching campground has been loaded.
        let items = []
        let dataAsOf = null
        while (true) {
          const page = await fetchCampgrounds({ bbox, region, ...filters, limit: PAGE_SIZE, offset: items.length })
          if (stale) return
          const batch = page.items ?? []
          items = items.concat(batch)
          dataAsOf = page.data_as_of ?? dataAsOf
          if (batch.length < PAGE_SIZE || items.length >= (page.total ?? 0)) break
        }
        setCampgrounds(items)
        setDataAsOf(dataAsOf)
      } catch (err) {
        if (!stale) console.error('fetchCampgrounds failed:', err)
      } finally {
        if (!stale) setLoading(false)
      }
    }, 400)
    return () => {
      stale = true
      clearTimeout(timerRef.current)
    }
  }, [bbox, filters, region])

  return { campgrounds, dataAsOf, loading }
}
