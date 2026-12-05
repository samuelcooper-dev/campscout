// URLs that come from the API (reservation links, photos) are only used when
// they are plain http(s). This keeps javascript:, data: and similar schemes out
// of href and src if a bad value ever reaches the database.
export function safeHttpUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

export function safeHttpUrls(values) {
  return Array.isArray(values) ? values.map(safeHttpUrl).filter(Boolean) : []
}
