import { useMemo } from 'react'
import { fetchAlerts } from '../api/client.js'
import { useRequest } from './useRequest.js'

export function useAlerts(id) {
  const request = useMemo(() => (id ? () => fetchAlerts(id) : null), [id])
  const { data, ...rest } = useRequest(request)
  return { alerts: data ?? [], ...rest }
}
