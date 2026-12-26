import { useMemo } from 'react'
import { fetchWeather } from '../api/client.js'
import { useRequest } from './useRequest.js'

export function useWeather(id) {
  const request = useMemo(() => (id ? () => fetchWeather(id) : null), [id])
  const { data, ...rest } = useRequest(request)
  return { rows: data ?? [], ...rest }
}
