import { useState } from 'react'
import { conditionsFor } from '../../search/params.js'
import DatePicker from 'react-datepicker'
import 'react-datepicker/dist/react-datepicker.css'
import { useApp } from '../../context/AppContext.jsx'
import { WILDLIFE_TAGS, LANDSCAPE_TAGS, ACTIVITY_TAGS } from '../../constants/tags.js'
import { WILDLIFE_LEGEND, primaryWildlifeGroup } from '../../emblems/wildlifeEmblems.js'
import { TERRAIN_LEGEND } from '../../emblems/terrainColors.js'
import { ACTIVITY_LEGEND } from '../../emblems/activityEmblems.js'
import { ChevronIcon, CloseIcon } from '../shared/Icons.jsx'
import { useSyncedThrough } from '../../hooks/useAvailability.js'
import { addDays, formatDay, parseDay, toDay } from '../DetailPanel/dates.js'
import styles from './FilterPanelNew.module.css'

const QUICK_AMENITIES = [
  { key: 'has_electricity', label: 'Electricity' },
  { key: 'pets_allowed', label: 'Pet friendly' },
  { key: 'has_showers', label: 'Showers' },
  { key: 'has_drinking_water', label: 'Water' },
]

const ALL_AMENITIES = [
  { key: 'has_electricity', label: 'Electricity' },
  { key: 'has_showers', label: 'Showers' },
  { key: 'has_toilets', label: 'Flush toilets' },
  { key: 'has_drinking_water', label: 'Drinking water' },
  { key: 'pets_allowed', label: 'Dog friendly' },
]

export function FilterPanelNew({ open = true }) {
  const { filters, setFilter, toggleTag, clearFilters, removeCondition } = useApp()
  const [advancedOpen, setAdvancedOpen] = useState(false)

  // Open the advanced section when a search switches on something inside it.
  const [seenSearch, setSeenSearch] = useState(null)
  if (filters.search !== seenSearch) {
    setSeenSearch(filters.search)
    const added = filters.search?.added
    if (added && (added.has_toilets || added.wildlife_tags?.length || added.terrain_tags?.length || added.activity_tags?.length)) {
      setAdvancedOpen(true)
    }
  }

  // Nights can only be picked where there is data. The departure day is not a
  // night, so it may be one day later.
  const syncedThrough = useSyncedThrough()
  const lastNight = syncedThrough ? parseDay(syncedThrough) : undefined

  function setArrival(date) {
    setFilter('availStart', date)
    if (date && filters.availEnd && toDay(filters.availEnd) <= toDay(date)) {
      setFilter('availEnd', null)
    }
  }

  const panelClass = [styles.panel, open ? styles.open : ''].filter(Boolean).join(' ')

  return (
    <aside className={panelClass}>
      <div className={styles.panelHandle} aria-hidden="true" />

      {/* Header */}
      <div className={styles.header}>
        <span className={styles.title}>Filters</span>
        <button className={styles.clearBtn} onClick={clearFilters} type="button">
          Clear all
        </button>
      </div>

      {filters.search && (
        <div className={styles.quickSection}>
          <div className={styles.quickLabel}>
            <span>Applied search</span>
          </div>
          <div className={styles.amenityChips}>
            {conditionsFor(filters).map(({ id, label }) => (
              <button
                key={id}
                className={`${styles.chip} ${styles.chipActive}`}
                onClick={() => removeCondition(id)}
                type="button"
                aria-label={`Turn off ${label}`}
              >
                <span className={styles.chipLabel}>{label}</span>
                <CloseIcon size={12} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Quick filters, always visible */}
      <div className={styles.quickSection}>
        <div className={styles.quickLabel}>
          <span>Quick filters</span>
        </div>

        {/* Amenities - Compact chips */}
        <div className={styles.amenityChips}>
          {QUICK_AMENITIES.map(({ key, label }) => (
            <button
              key={key}
              className={`${styles.chip} ${filters[key] ? styles.chipActive : ''}`}
              onClick={() => setFilter(key, !filters[key])}
              type="button"
            >
              <span className={styles.chipLabel}>{label}</span>
            </button>
          ))}
        </div>

        {/* Dates */}
        <div className={styles.dateSection}>
          <label className={styles.dateLabel} htmlFor="arrival-date">Arrival date</label>
          <DatePicker
            id="arrival-date"
            selected={filters.availStart}
            onChange={setArrival}
            selectsStart
            startDate={filters.availStart}
            endDate={filters.availEnd}
            minDate={new Date()}
            maxDate={lastNight}
            placeholderText="Select date"
            className={styles.dateInput}
            popperPlacement="bottom-start"
          />

          <label className={styles.dateLabel} htmlFor="departure-date">Departure date</label>
          <DatePicker
            id="departure-date"
            selected={filters.availEnd}
            onChange={(d) => setFilter('availEnd', d)}
            selectsEnd
            startDate={filters.availStart}
            endDate={filters.availEnd}
            minDate={addDays(filters.availStart || new Date(), 1)}
            maxDate={lastNight && addDays(lastNight, 1)}
            placeholderText="Select date"
            className={styles.dateInput}
            popperPlacement="bottom-start"
          />

          {syncedThrough && (
            <p className={styles.dateHint}>Availability data runs through {formatDay(syncedThrough)}</p>
          )}
        </div>
      </div>

      {/* Advanced filters, collapsible */}
      <div className={styles.advancedSection}>
        <button
          className={styles.advancedToggle}
          onClick={() => setAdvancedOpen(!advancedOpen)}
          type="button"
          aria-expanded={advancedOpen}
        >
          <span className={styles.advancedLabel}>Advanced filters</span>
          <span className={`${styles.chevron} ${advancedOpen ? styles.chevronOpen : ''}`}>
            <ChevronIcon direction="down" size={16} />
          </span>
        </button>

        {advancedOpen && (
          <div className={styles.advancedContent}>
            {/* All amenities */}
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>All amenities</h3>
              {ALL_AMENITIES.map(({ key, label }) => (
                <label key={key} className={styles.checkLabel}>
                  <input
                    type="checkbox"
                    checked={filters[key]}
                    onChange={(e) => setFilter(key, e.target.checked)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </section>

            {/* Wildlife */}
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Wildlife</h3>
              <div className={styles.emblemGrid}>
                {WILDLIFE_LEGEND.map(({ group, label, svg }) => {
                  const tagsInGroup = WILDLIFE_TAGS.filter(
                    t => (primaryWildlifeGroup([t]) ?? 'other') === group
                  )
                  const anyActive = tagsInGroup.some(t => filters.wildlife_tags.includes(t))
                  return (
                    <button
                      key={group}
                      className={`${styles.emblemBtn} ${anyActive ? styles.emblemActive : ''}`}
                      onClick={() => tagsInGroup.forEach(t => {
                        if (anyActive ? filters.wildlife_tags.includes(t) : !filters.wildlife_tags.includes(t)) {
                          toggleTag('wildlife_tags', t)
                        }
                      })}
                      type="button"
                      title={label}
                    >
                      <span
                        className={styles.emblemIcon}
                        dangerouslySetInnerHTML={{ __html: svg }}
                      />
                      <span className={styles.emblemLabel}>{label}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Landscape */}
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Landscape</h3>
              <div className={styles.emblemGrid3}>
                {TERRAIN_LEGEND.map(({ id, label, color, svg, keywords }) => {
                  const tagsInGroup = LANDSCAPE_TAGS.filter(t => keywords.includes(t.toLowerCase()))
                  const anyActive = tagsInGroup.some(t => filters.terrain_tags.includes(t))
                  return (
                    <button
                      key={id}
                      className={`${styles.emblemBtn} ${anyActive ? styles.emblemActive : ''}`}
                      onClick={() => tagsInGroup.forEach(t => {
                        if (anyActive ? filters.terrain_tags.includes(t) : !filters.terrain_tags.includes(t)) {
                          toggleTag('terrain_tags', t)
                        }
                      })}
                      type="button"
                      title={label}
                    >
                      <span
                        className={styles.emblemIcon}
                        style={{ color: anyActive ? color : undefined }}
                        dangerouslySetInnerHTML={{ __html: svg }}
                      />
                      <span className={styles.emblemLabel}>{label}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Activities */}
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Activities</h3>
              <div className={styles.emblemGrid3}>
                {ACTIVITY_LEGEND.map(({ id, label, svg, keywords }) => {
                  const tagsInGroup = ACTIVITY_TAGS.filter(t => keywords.includes(t.toLowerCase()))
                  const anyActive = tagsInGroup.some(t => filters.activity_tags.includes(t))
                  return (
                    <button
                      key={id}
                      className={`${styles.emblemBtn} ${anyActive ? styles.emblemActive : ''}`}
                      onClick={() => tagsInGroup.forEach(t => {
                        if (anyActive ? filters.activity_tags.includes(t) : !filters.activity_tags.includes(t)) {
                          toggleTag('activity_tags', t)
                        }
                      })}
                      type="button"
                      title={label}
                    >
                      <span
                        className={styles.emblemIcon}
                        dangerouslySetInnerHTML={{ __html: svg }}
                      />
                      <span className={styles.emblemLabel}>{label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>
        )}
      </div>
    </aside>
  )
}
