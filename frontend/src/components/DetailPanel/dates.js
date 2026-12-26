// Calendar dates travel as 'YYYY-MM-DD'. `new Date('YYYY-MM-DD')` reads that as
// UTC midnight, which is the day before in US time zones, so build local dates.

export function parseDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function toDay(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n)
}

export function formatDay(day) {
  return parseDay(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** The nights of a stay: arrival up to, not including, departure. */
export function nightsBetween(from, to) {
  const nights = []
  for (let d = parseDay(from); toDay(d) < to; d = addDays(d, 1)) nights.push(toDay(d))
  return nights
}
