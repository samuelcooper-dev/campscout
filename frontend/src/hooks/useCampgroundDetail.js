import { useMemo } from 'react'
import { fetchCampgroundDetail } from '../api/client.js'
import { useRequest } from './useRequest.js'

export function useCampgroundDetail(id) {
  const request = useMemo(() => (id ? () => fetchCampgroundDetail(id) : null), [id])
  const { data, ...rest } = useRequest(request)
  return { detail: data, ...rest }
}
