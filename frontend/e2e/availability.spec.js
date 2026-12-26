import { test, expect } from '@playwright/test'
import { mockNetwork, CAMPGROUNDS } from './fixtures.js'

// Availability and the detail panel, using the response shape the API really
// sends (AvailabilityResponse in src/api/schemas.py).

// US Eastern is where 'YYYY-MM-DD' parsed as UTC shows up a day early.
test.use({ timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 } })

const NOW = new Date('2026-12-26T12:00:00-05:00')
const NIGHTS = ['2026-12-29', '2026-12-30']

function site(n, extra = {}) {
  return {
    rec_campsite_id: String(9000 + n),
    name: `Site 00${n}`,
    loop: 'Pine Loop',
    site_type: 'STANDARD NONELECTRIC',
    reserve_type: 'site_specific',
    available_dates: NIGHTS,
    total_dates: 2,
    ...extra,
  }
}

function availability(sites, extra = {}) {
  return {
    sites,
    available_site_count: sites.filter((s) => s.available_dates.length).length,
    fcfs_only: false,
    walk_in_only: false,
    no_data: false,
    syncing: false,
    synced_through: '2027-02-28',
    start: '2026-12-29',
    end: '2026-12-31',
    ...extra,
  }
}

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const path = (suffix) => (url) => url.pathname === `/api/campgrounds/${suffix}`

async function open(page, { avail = availability([site(1), site(2)]), lastDate = '2027-02-28' } = {}) {
  await page.clock.setFixedTime(NOW)
  await mockNetwork(page)
  // Registered after mockNetwork, so these take precedence.
  await page.route(path('availability-window'), (route) => json(route, { last_date: lastDate }))
  await page.route(/\/api\/campgrounds\/\d+\/availability\?/, (route) =>
    typeof avail === 'function' ? avail(route) : json(route, avail))
  await page.goto('/?region=southeast')
}

const marker = (page, name) => page.locator(`.leaflet-marker-icon[title="${name}"]`)
const panel = (page) => page.locator('aside').filter({ has: page.getByRole('tablist') })
const arrival = (page) => page.getByPlaceholder('Select date').nth(0)
const departure = (page) => page.getByPlaceholder('Select date').nth(1)
const cards = (page) => panel(page).getByRole('list', { name: 'Available sites' }).getByRole('listitem')

async function pickDate(input, value) {
  await input.fill(value)
  await input.press('Enter')
}

async function setDates(page, from = '12/29/2026', to = '12/31/2026') {
  await pickDate(arrival(page), from)
  await pickDate(departure(page), to)
}

async function showAvailability(page, name = 'Atlanta Camp') {
  await marker(page, name).click()
  await panel(page).getByRole('tab', { name: 'Availability' }).click()
}

test('each site shows name, loop and dates, and the count matches the cards', async ({ page }) => {
  await open(page)
  await setDates(page)
  await showAvailability(page)

  await expect(cards(page)).toHaveCount(2)
  await expect(panel(page).getByText('2 sites available')).toBeVisible()
  const first = cards(page).first()
  await expect(first).toContainText('Site 001')
  await expect(first).toContainText('Pine Loop')
  await expect(first).toContainText('Dec 29')
  await expect(first).toContainText('Dec 30')
  await expect(first).not.toContainText('Dec 28')
  await expect(panel(page)).toContainText('Dec 29 to Dec 31, 2 nights')
})

test('sites free on only some nights are not listed or counted', async ({ page }) => {
  // What an API that has not been redeployed yet would send.
  await open(page, {
    avail: availability([
      site(1, { available_dates: [...NIGHTS, '2026-12-31'], total_dates: 3 }),
      site(2, { available_dates: ['2026-12-29'] }),
      site(3, { available_dates: [] }),
    ]),
  })
  await setDates(page)
  await showAvailability(page)

  await expect(panel(page).getByText('1 site available')).toBeVisible()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page).first()).toContainText('Site 001')
  await expect(cards(page).first()).not.toContainText('Dec 31')
})

test('no free sites says so', async ({ page }) => {
  await open(page, { avail: availability([]) })
  await setDates(page)
  await showAvailability(page)
  await expect(panel(page).getByText('No sites available')).toBeVisible()
})

for (const timezoneId of ['America/New_York', 'Asia/Tokyo']) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId })

    test('the chosen calendar dates are the ones requested', async ({ page }) => {
      const requests = []
      await open(page, {
        avail: (route) => {
          requests.push(new URL(route.request().url()).searchParams)
          return json(route, availability([site(1)]))
        },
      })
      await setDates(page)
      await showAvailability(page)
      await expect(cards(page)).toHaveCount(1)
      expect(requests.at(-1).get('start')).toBe('2026-12-29')
      expect(requests.at(-1).get('end')).toBe('2026-12-31')
      await expect(cards(page).first()).toContainText('Dec 29')
    })
  })
}

test('a failed request shows an error with a retry, not "No sites available"', async ({ page }) => {
  let fail = true
  await open(page, {
    avail: (route) =>
      fail ? json(route, { detail: 'boom' }, 500) : json(route, availability([site(1)])),
  })
  await setDates(page)
  await showAvailability(page)

  await expect(panel(page).getByRole('alert')).toContainText('Could not load availability')
  await expect(panel(page).getByText('No sites available')).toHaveCount(0)

  fail = false
  await panel(page).getByRole('button', { name: 'Try again' }).click()
  await expect(cards(page)).toHaveCount(1)
})

test('dates beyond the synced data are unknown, not booked', async ({ page }) => {
  await open(page, { avail: availability([], { synced_through: '2026-12-29' }) })
  await setDates(page)
  await showAvailability(page)

  await expect(panel(page).getByText('Availability unknown')).toBeVisible()
  await expect(panel(page)).toContainText('Dec 29')
  await expect(panel(page).getByText('No sites available')).toHaveCount(0)
})

test('the date picker stops at the last synced night', async ({ page }) => {
  await open(page, { lastDate: '2026-12-30' })
  await expect(page.getByText('Availability data runs through Dec 30')).toBeVisible()

  const dayCell = (n) =>
    page.locator(`.react-datepicker__day--0${n}:not(.react-datepicker__day--outside-month)`)

  await arrival(page).click()
  await expect(dayCell(30)).toHaveAttribute('aria-disabled', 'false')
  await expect(dayCell(31)).toHaveAttribute('aria-disabled', 'true')
  await arrival(page).press('Escape')

  // Leaving on the 31st is fine: the last night is the 30th.
  await pickDate(arrival(page), '12/29/2026')
  await departure(page).click()
  await expect(dayCell(29)).toHaveAttribute('aria-disabled', 'true')
  await expect(dayCell(31)).toHaveAttribute('aria-disabled', 'false')
})

test('moving arrival to or past departure clears departure', async ({ page }) => {
  await open(page)
  await setDates(page)
  await pickDate(arrival(page), '12/31/2026')
  await expect(departure(page)).toHaveValue('')
})

test('a slow earlier response cannot replace a newer campground', async ({ page }) => {
  await open(page, {
    avail: async (route) => {
      const slow = route.request().url().includes('/campgrounds/1/')
      if (slow) await new Promise((r) => setTimeout(r, 2000))
      return json(route, availability([site(slow ? 1 : 2)]))
    },
  })
  await page.route(path('1'), async (route) => {
    await new Promise((r) => setTimeout(r, 2000))
    return json(route, { ...CAMPGROUNDS[0], description: 'Old campground' })
  })
  await setDates(page)

  const slowDone = page.waitForResponse((r) => r.url().endsWith('/api/campgrounds/1'))
  await marker(page, 'Atlanta Camp').click()
  await marker(page, 'Nashville Camp').click()
  await panel(page).getByRole('tab', { name: 'Availability' }).click()
  await expect(cards(page).first()).toContainText('Site 002')
  await slowDone
  await page.waitForTimeout(300)

  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Nashville Camp')
  await expect(cards(page).first()).toContainText('Site 002')
})

test('switching campgrounds resets the tab and shows nothing from the last one', async ({ page }) => {
  await open(page)
  await page.route(path('3'), async (route) => {
    await new Promise((r) => setTimeout(r, 1500))
    return json(route, CAMPGROUNDS[2])
  })
  await marker(page, 'Atlanta Camp').click()
  await panel(page).getByRole('tab', { name: 'Weather' }).click()
  await marker(page, 'Nashville Camp').click()

  // While Nashville loads, Atlanta must not still be on screen.
  await expect(page.getByRole('heading', { level: 2, name: 'Atlanta Camp' })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 2, name: 'Nashville Camp' })).toBeVisible()
  await expect(panel(page).getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
})

test('missing information reads "Unknown"', async ({ page }) => {
  await open(page)
  await page.route(path('1'), (route) =>
    json(route, {
      ...CAMPGROUNDS[0],
      activity_tags: [],
      terrain_tags: null,
      wildlife_tags: [],
      has_electricity: false,
      has_toilets: false,
      has_drinking_water: false,
      pets_allowed: false,
    }))
  await page.route(path('1/weather'), (route) => json(route, []))
  await marker(page, 'Atlanta Camp').click()

  await expect(panel(page).getByText('Unknown', { exact: true })).toHaveCount(4)
  await panel(page).getByRole('tab', { name: 'Weather' }).click()
  await expect(panel(page)).toContainText('Unknown. There is no forecast for this campground.')
  await expect(panel(page)).not.toContainText(/being processed/i)
})

test('failed weather and alerts requests are reported as errors', async ({ page }) => {
  await open(page)
  await page.route(path('1/weather'), (route) => json(route, {}, 500))
  await page.route(path('1/alerts'), (route) => json(route, {}, 500))
  await marker(page, 'Atlanta Camp').click()

  await expect(panel(page).getByRole('alert')).toContainText('Could not load alerts')
  await panel(page).getByRole('tab', { name: 'Weather' }).click()
  await expect(panel(page).getByRole('alert')).toContainText('Could not load the forecast')
})
