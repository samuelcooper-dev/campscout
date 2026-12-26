import { useState } from 'react'
import { useApp } from '../../context/AppContext.jsx'
import { useCampgroundDetail } from '../../hooks/useCampgroundDetail.js'
import { useWeather } from '../../hooks/useWeather.js'
import { useAlerts } from '../../hooks/useAlerts.js'
import { useAvailability } from '../../hooks/useAvailability.js'
import { LoadingSpinner } from '../shared/LoadingSpinner.jsx'
import { PhotoGallery } from './PhotoGallery.jsx'
import { CloseIcon, ExternalLinkIcon, WeatherIcon } from '../shared/Icons.jsx'
import { getWildlifeIcon, primaryWildlifeGroup } from '../../emblems/wildlifeEmblems.js'
import { getTerrainColor, getTerrainIcon } from '../../emblems/terrainColors.js'
import { getActivityIcon } from '../../emblems/activityEmblems.js'
import { safeHttpUrl, safeHttpUrls } from '../../utils/safeUrl.js'
import { formatDay, nightsBetween, toDay } from './dates.js'
import styles from './DetailPanelNew.module.css'

const AMENITY_LABELS = [
  { key: 'has_electricity', label: 'Electricity' },
  { key: 'has_showers', label: 'Showers' },
  { key: 'has_toilets', label: 'Flush toilets' },
  { key: 'has_drinking_water', label: 'Drinking water' },
  { key: 'pets_allowed', label: 'Dog friendly' },
  { key: 'ada_accessible', label: 'ADA accessible' },
]

/** Small icon bubble: SVG inside a circle, tooltip label */
function IconBubble({ icon, label, dotColor }) {
  return (
    <span
      title={label}
      className={styles.iconBubble}
      style={dotColor ? { borderColor: dotColor, color: dotColor } : {}}
      aria-label={label}
    >
      <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }} />
    </span>
  )
}

/** Compact alert rows */
const ALERT_COLORS = {
  Danger: 'var(--color-danger)',
  'Park Closure': 'var(--color-danger)',
  Caution: 'var(--color-caution)',
  Information: 'var(--color-info)',
}

function AlertsSummary({ alerts }) {
  if (!alerts?.length) return null
  return (
    <div className={styles.alertsCompact}>
      {alerts.slice(0, 3).map((a, i) => (
        <div key={i} className={styles.alertCompactRow}>
          <span
            className={styles.alertCompactBadge}
            style={{ background: ALERT_COLORS[a.category] ?? 'var(--color-info)' }}
          >
            {a.category ?? 'Alert'}
          </span>
          <span className={styles.alertCompactTitle}>{a.title}</span>
        </div>
      ))}
      {alerts.length > 3 && (
        <p className={styles.alertCompactMore}>+{alerts.length - 3} more</p>
      )}
    </div>
  )
}

/** A request that failed, kept apart from "there is nothing to show" */
function ErrorNotice({ message, onRetry }) {
  return (
    <div className={styles.errorNotice} role="alert">
      <p>{message}</p>
      <button type="button" className={styles.retryBtn} onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}

function Loading() {
  return <div className={styles.center}><LoadingSpinner size={24} /></div>
}

function Unknown() {
  return <p className={styles.unknown}>Unknown</p>
}

/** Overview Tab Content */
function OverviewTab({ detail, alerts, alertsError, onRetryAlerts }) {
  // Pre-compute icon lists
  const seenAct = new Set()
  const actIcons = (detail.activity_tags ?? [])
    .map(t => ({ icon: getActivityIcon(t), label: t }))
    .filter(({ icon }) => icon && !seenAct.has(icon) && seenAct.add(icon))

  const seenTer = new Set()
  const terIcons = (detail.terrain_tags ?? [])
    .map(t => ({ icon: getTerrainIcon(t), label: t, dotColor: getTerrainColor(t) }))
    .filter(({ icon }) => icon && !seenTer.has(icon) && seenTer.add(icon))
  const terDots = (detail.terrain_tags ?? [])
    .filter(t => !getTerrainIcon(t) && getTerrainColor(t))
    .map(t => ({ label: t, dotColor: getTerrainColor(t) }))

  const seenWild = new Set()
  const wildIcons = (detail.wildlife_tags ?? [])
    .map(t => {
      const group = primaryWildlifeGroup([t])
      const icon = getWildlifeIcon(group)
      return { icon, label: t }
    })
    .filter(({ icon }) => icon && !seenWild.has(icon) && seenWild.add(icon))

  return (
    <div className={styles.tabContent}>
      {/* Activities */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Activities</h3>
        {actIcons.length > 0 ? (
          <div className={styles.bubbleRow}>
            {actIcons.map(({ icon, label }) => (
              <IconBubble key={label} icon={icon} label={label} />
            ))}
          </div>
        ) : (
          <Unknown />
        )}
      </section>

      {/* Landscape */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Landscape</h3>
        {(terIcons.length > 0 || terDots.length > 0) ? (
          <div className={styles.bubbleRow}>
            {terIcons.map(({ icon, label, dotColor }) => (
              <IconBubble key={label} icon={icon} label={label} dotColor={dotColor} />
            ))}
            {terDots.map(({ label, dotColor }) => (
              <span key={label} title={label} className={styles.dotBubble} style={{ background: dotColor }} aria-label={label} />
            ))}
          </div>
        ) : (
          <Unknown />
        )}
      </section>

      {/* Wildlife */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Wildlife</h3>
        {wildIcons.length > 0 ? (
          <div className={styles.bubbleRow}>
            {wildIcons.map(({ icon, label }) => (
              <IconBubble key={label} icon={icon} label={label} />
            ))}
          </div>
        ) : (
          <Unknown />
        )}
      </section>

      {/* Amenities */}
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>Amenities</h3>
        {AMENITY_LABELS.some(({ key }) => detail[key]) ? (
          <div className={styles.amenityChips}>
            {AMENITY_LABELS.map(({ key, label }) =>
              detail[key] ? (
                <span key={key} className={styles.amenityChip}>
                  <span>{label}</span>
                </span>
              ) : null
            )}
          </div>
        ) : (
          <Unknown />
        )}
      </section>

      {/* Alerts */}
      {alertsError && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Alerts</h3>
          <ErrorNotice message="Could not load alerts." onRetry={onRetryAlerts} />
        </section>
      )}
      {alerts?.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Alerts</h3>
          <AlertsSummary alerts={alerts} />
        </section>
      )}

      {/* Description */}
      {detail.description && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>About</h3>
          <p className={styles.description}>{detail.description}</p>
        </section>
      )}

      {/* Stay limit info */}
      {detail.stay_limit && (
        <p className={styles.meta}>Stay limit: {detail.stay_limit}</p>
      )}
    </div>
  )
}

/** Weather Tab Content */
function WeatherTab({ weatherRows, loading, error, onRetry, isStale }) {
  if (error || loading) {
    return (
      <div className={styles.tabContent}>
        {error
          ? <ErrorNotice message="Could not load the forecast." onRetry={onRetry} />
          : <Loading />}
      </div>
    )
  }

  if (!weatherRows?.length) {
    return (
      <div className={styles.tabContent}>
        <p className={styles.unknown}>Unknown. There is no forecast for this campground.</p>
      </div>
    )
  }

  const grouped = {}
  for (const r of weatherRows) {
    if (!grouped[r.forecast_date]) grouped[r.forecast_date] = {}
    grouped[r.forecast_date][r.is_daytime ? 'day' : 'night'] = r
  }
  const days = Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 7)

  return (
    <div className={styles.tabContent}>
      {isStale && <div className={styles.staleWarning}>Weather may be outdated.</div>}
      <div className={styles.wxGrid}>
        {days.map(([date, { day, night }]) => {
          const dateObj = new Date(date + 'T12:00:00')
          const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'long' })
          const monthDay = dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

          return (
            <div key={date} className={styles.wxCard}>
              <div className={styles.wxCardHeader}>
                <span className={styles.wxCardWeekday}>{weekday}</span>
                <span className={styles.wxCardDate}>{monthDay}</span>
              </div>

              {/* Day */}
              <div className={styles.wxCardPeriod}>
                <span className={styles.wxCardLabel}>Day</span>
                <span className={styles.wxCardEmoji} aria-hidden="true">
                  {day && <WeatherIcon forecast={day.short_forecast} />}
                </span>
                <span className={styles.wxCardTemp}>{day ? `${day.temperature_f}°F` : 'n/a'}</span>
                {day?.short_forecast && (
                  <span className={styles.wxCardForecast}>{day.short_forecast}</span>
                )}
              </div>

              {/* Night */}
              <div className={styles.wxCardPeriod}>
                <span className={styles.wxCardLabel}>Night</span>
                <span className={styles.wxCardEmoji} aria-hidden="true">
                  {night && <WeatherIcon forecast={night.short_forecast} />}
                </span>
                <span className={styles.wxCardTemp}>{night ? `${night.temperature_f}°F` : 'n/a'}</span>
                {night?.short_forecast && (
                  <span className={styles.wxCardForecast}>{night.short_forecast}</span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function AvailabilityMessage({ title, children }) {
  return (
    <div className={styles.tabContent}>
      <div className={styles.availStatusCard}>
        <div className={styles.availText}>
          <strong>{title}</strong>
          <p>{children}</p>
        </div>
      </div>
    </div>
  )
}

/** Availability Tab Content */
function AvailabilityTab({ availability, filters, detail }) {
  const { data: availData, loading, error, retry } = availability

  // No campsite records at all: walk-in, primitive, or not yet ingested
  if (availData?.no_data) {
    return (
      <div className={styles.tabContent}>
        <div className={styles.availStatusCard}>
          <div className={styles.availText}>
            <strong>Contact the ranger station</strong>
            <p>No online reservation data. Walk in or call ahead for availability.</p>
          </div>
        </div>
      </div>
    )
  }

  // Campsites exist but availability has not been synced yet
  if (availData?.syncing) {
    return (
      <div className={styles.tabContent}>
        <div className={styles.availStatusCard}>
          <div className={styles.availText}>
            <strong>Availability syncing</strong>
            <p>Data is being loaded. Check back soon.</p>
          </div>
        </div>
      </div>
    )
  }

  // Walk-in or primitive: all campsites require hiking in
  if (availData?.walk_in_only) {
    return (
      <div className={styles.tabContent}>
        <div className={styles.availStatusCard}>
          <div className={styles.availText}>
            <strong>Walk-in or primitive site</strong>
            <p>No vehicle access to the campsite. Hike in and claim a spot. No reservation is needed, but call ahead to confirm availability.</p>
          </div>
        </div>
      </div>
    )
  }

  // FCFS campground
  if (availData?.fcfs_only) {
    return (
      <div className={styles.tabContent}>
        <div className={styles.availStatusCard}>
          <div className={styles.availText}>
            <strong>First come, first served</strong>
            <p>No online reservations. Contact the ranger station for availability.</p>
          </div>
        </div>
      </div>
    )
  }

  // No dates selected
  if (!filters.availStart || !filters.availEnd) {
    return (
      <AvailabilityMessage title="Select dates to check availability">
        Use the filter panel to set your arrival and departure dates
      </AvailabilityMessage>
    )
  }

  const from = toDay(filters.availStart)
  const to = toDay(filters.availEnd)
  if (to <= from) {
    return (
      <AvailabilityMessage title="Check your dates">
        Departure must be after arrival.
      </AvailabilityMessage>
    )
  }

  if (error) {
    return (
      <div className={styles.tabContent}>
        <ErrorNotice message="Could not load availability." onRetry={retry} />
      </div>
    )
  }

  if (loading || !availData) {
    return <div className={styles.tabContent}><Loading /></div>
  }

  const nights = nightsBetween(from, to)
  // Only sites free every night of the stay, whatever the server sends.
  const sites = availData.sites.filter((site) => nights.every((n) => site.available_dates.includes(n)))
  const count = sites.length
  const stay = `${formatDay(from)} to ${formatDay(to)}, ${nights.length} night${nights.length !== 1 ? 's' : ''}`

  // Nights past the last synced date are not known to be booked.
  const through = availData.synced_through
  const unknown = count === 0 && (through === null || (through && nights.at(-1) > through))

  let headline = `${count} site${count !== 1 ? 's' : ''} available`
  if (count === 0) headline = unknown ? 'Availability unknown' : 'No sites available'

  return (
    <div className={styles.tabContent}>
      {/* Status summary */}
      <div className={`${styles.availStatusCard} ${count > 0 ? styles.availStatusGood : styles.availStatusNone}`}>
        <div className={styles.availText}>
          <strong>{headline}</strong>
          <p>{stay}</p>
          {unknown && (
            <p>
              {through
                ? `Availability data for this campground runs through ${formatDay(through)}.`
                : 'No availability has been published for this campground.'}
            </p>
          )}
        </div>
      </div>

      {/* Available sites list */}
      {count > 0 && (
        <div className={styles.sitesList}>
          <h3 className={styles.sectionTitle}>Available sites</h3>
          <ul className={styles.sitesList} aria-label="Available sites">
            {sites.map((site) => (
              <li key={site.rec_campsite_id} className={styles.siteCard}>
                <div className={styles.siteHeader}>
                  <span className={styles.siteName}>{site.name ?? 'Unnamed site'}</span>
                  <span className={styles.siteLoop}>{site.loop ?? 'Loop unknown'}</span>
                </div>
                {site.site_type && <span className={styles.siteType}>{site.site_type}</span>}
                <div className={styles.siteDates}>
                  <span className={styles.siteDatesLabel}>Free nights</span>
                  <div className={styles.siteDatesList}>
                    {nights.length <= 7 ? (
                      nights.map((n) => (
                        <span key={n} className={styles.siteDateChip}>{formatDay(n)}</span>
                      ))
                    ) : (
                      <span className={styles.siteDateChip}>
                        Every night, {formatDay(nights[0])} to {formatDay(nights.at(-1))}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Reservation link */}
      {safeHttpUrl(detail.reservation_url) && (
        <a
          href={safeHttpUrl(detail.reservation_url)}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.reserveLink}
        >
          Reserve on Recreation.gov <ExternalLinkIcon size={14} />
        </a>
      )}
    </div>
  )
}

function PanelContent({ id, filters, onClose }) {
  const { detail, loading, retry } = useCampgroundDetail(id)
  const weather = useWeather(id)
  const alerts = useAlerts(id)
  const availability = useAvailability(id, filters.availStart, filters.availEnd)
  const [activeTab, setActiveTab] = useState('overview')

  if (!detail) {
    return (
      <div className={styles.center}>
        {loading
          ? <LoadingSpinner size={28} />
          : <ErrorNotice message="Could not load this campground." onRetry={retry} />}
      </div>
    )
  }

  return (
    <>
      {/* Sticky top: photo gallery + name bar */}
      <div className={styles.stickyTop}>
        <PhotoGallery urls={safeHttpUrls(detail.photo_urls)} />
        <div className={styles.nameBar}>
          <div className={styles.nameGroup}>
            <h2 className={styles.name}>{detail.name}</h2>
            {detail.state_code && (
              <span className={styles.state}>{detail.state_code}</span>
            )}
          </div>
          <button
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="Close"
            type="button"
          >
            <CloseIcon size={18} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className={styles.tabs} role="tablist">
        <button
          className={`${styles.tab} ${activeTab === 'overview' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('overview')}
          role="tab"
          aria-selected={activeTab === 'overview'}
          type="button"
        >
          Overview
        </button>
        <button
          className={`${styles.tab} ${activeTab === 'weather' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('weather')}
          role="tab"
          aria-selected={activeTab === 'weather'}
          type="button"
        >
          Weather
        </button>
        <button
          className={`${styles.tab} ${activeTab === 'availability' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('availability')}
          role="tab"
          aria-selected={activeTab === 'availability'}
          type="button"
        >
          Availability
        </button>
      </div>

      {/* Tab content */}
      <div className={styles.body}>
        {activeTab === 'overview' && (
          <OverviewTab
            detail={detail}
            alerts={alerts.alerts}
            alertsError={alerts.error}
            onRetryAlerts={alerts.retry}
          />
        )}
        {activeTab === 'weather' && (
          <WeatherTab
            weatherRows={weather.rows}
            loading={weather.loading}
            error={weather.error}
            onRetry={weather.retry}
            isStale={detail.weather_stale}
          />
        )}
        {activeTab === 'availability' && (
          <AvailabilityTab availability={availability} filters={filters} detail={detail} />
        )}
      </div>
    </>
  )
}

export function DetailPanelNew() {
  const { selectedId, setSelectedId, filters } = useApp()

  if (!selectedId) return null

  return (
    <aside className={styles.panel}>
      <PanelContent
        key={selectedId}
        id={selectedId}
        filters={filters}
        onClose={() => setSelectedId(null)}
      />
    </aside>
  )
}
