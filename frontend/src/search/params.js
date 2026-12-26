const pad = (n) => String(n).padStart(2, '0')
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export const AMENITY_LABELS = {
  has_electricity: 'Electricity',
  has_showers: 'Showers',
  has_toilets: 'Toilets',
  has_drinking_water: 'Drinking water',
  pets_allowed: 'Pets allowed',
}
export const TAG_FIELDS = ['wildlife_tags', 'terrain_tags', 'activity_tags']

export const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1)

export function placeLabel(place) {
  if (place.state) return `In ${place.label}`
  return `Within ${place.radius_miles} miles of ${place.label}`
}

// Request parameters for the filters. Dates and place only apply to a search.
export function queryFor(filters) {
  const { search, availStart, availEnd, ...rest } = filters
  if (!search) return rest
  const dated = availStart && availEnd
  return {
    ...rest,
    place: search.place,
    avail_start: dated ? isoDay(availStart) : undefined,
    avail_end: dated ? isoDay(availEnd) : undefined,
  }
}

// Each condition narrowing the results, with the filters that would remain without it.
export function conditionsFor(filters) {
  const list = []
  const { search, availStart, availEnd } = filters
  if (search?.place) {
    list.push({ id: 'place', label: placeLabel(search.place), without: { ...filters, search: { ...search, place: null } } })
  }
  for (const [field, label] of Object.entries(AMENITY_LABELS)) {
    if (filters[field]) list.push({ id: field, label, without: { ...filters, [field]: false } })
  }
  for (const field of TAG_FIELDS) {
    for (const tag of filters[field]) {
      list.push({
        id: `${field}:${tag}`,
        label: capitalize(tag),
        without: { ...filters, [field]: filters[field].filter((t) => t !== tag) },
      })
    }
  }
  if (availStart && availEnd) {
    const short = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    list.push({ id: 'dates', label: `${short(availStart)} to ${short(availEnd)}`, without: { ...filters, availStart: null, availEnd: null } })
  }
  return list
}
