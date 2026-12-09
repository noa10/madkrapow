/**
 * Bridge between the store's operating hours and GrabFood's `openingHour`
 * schedule.
 *
 * Grab is the source of truth, so this module has to translate in both
 * directions without ever making the store look more open than Grab allows:
 *
 *  - Grab allows up to three periods per day and windows that cross midnight.
 *  - `store_settings.operating_hours` holds up to two windows per day — lunch
 *    and dinner, see `DayHours` — that must close before midnight.
 *
 * Anything Grab expresses beyond that model is reduced to the safe subset —
 * contiguous periods merge, an overnight window is clipped at 23:59, and a
 * genuinely split day keeps its first two periods — and reported as a warning so
 * the admin card can say the mirror is partial instead of silently diverging.
 */

import {
  type DayHours,
  type DayKey,
  type OperatingHours,
  dayWindows,
  isValidTimeString,
  listDayKeys,
  timeToMinutes,
} from '@/lib/utils/operating-hours'
import type { GrabStoreHourPeriod } from './types'

/** Grab allows five opening-hours updates in any rolling 24 hours. */
export const GRAB_OPENING_HOURS_DAILY_LIMIT = 5

const DAY_WINDOW_LABELS: Record<DayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}

/** Grab may report an end-of-day `24:00`; our model stops at 23:59. */
function normalizeGrabTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '24:00') return '23:59'
  return isValidTimeString(trimmed) ? trimmed : null
}

interface ParsedPeriod {
  start: number
  end: number
  startTime: string
  endTime: string
}

function parsePeriods(raw: unknown): ParsedPeriod[] {
  if (!Array.isArray(raw)) return []
  const parsed: ParsedPeriod[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const startTime = normalizeGrabTime(
      (entry as { startTime?: unknown }).startTime
    )
    const endTime = normalizeGrabTime((entry as { endTime?: unknown }).endTime)
    if (!startTime || !endTime) continue
    const start = timeToMinutes(startTime)!
    const end = timeToMinutes(endTime)!
    if (end <= start) continue
    parsed.push({ start, end, startTime, endTime })
  }
  return parsed.sort((a, b) => a.start - b.start)
}

/** Merge periods that touch or overlap: 11:00-15:00 + 15:00-22:00 → 11:00-22:00. */
function mergeContiguous(periods: ParsedPeriod[]): ParsedPeriod[] {
  const merged: ParsedPeriod[] = []
  for (const period of periods) {
    const last = merged[merged.length - 1]
    if (last && period.start <= last.end) {
      if (period.end > last.end) {
        last.end = period.end
        last.endTime = period.endTime
      }
      continue
    }
    merged.push({ ...period })
  }
  return merged
}

/**
 * Map one day of Grab periods onto our windows.
 *
 * Returns null for a closed day. Pushes a warning whenever information is lost
 * so the difference is visible rather than silent.
 */
export function mapGrabDay(
  day: DayKey,
  raw: unknown
): { day: DayHours | null; warnings: string[] } {
  const label = DAY_WINDOW_LABELS[day]
  const periods = parsePeriods(raw)
  if (periods.length === 0) return { day: null, warnings: [] }

  const warnings: string[] = []
  const merged = mergeContiguous(periods)
  const [first, second] = merged
  const mapped: DayHours = { open: first.startTime, close: first.endTime }
  if (second) {
    mapped.open2 = second.startTime
    mapped.close2 = second.endTime
  }
  if (merged.length > 2) {
    const covered = merged
      .slice(0, 2)
      .map((period) => `${period.startTime}-${period.endTime}`)
      .join(' and ')
    warnings.push(
      `${label} has ${merged.length} separate Grab windows; the mirror only covers ${covered}.`
    )
  }
  return { day: mapped, warnings }
}

export interface GrabHoursMapping {
  hours: OperatingHours
  /** Human-readable notes about anything Grab expressed that we cannot hold. */
  warnings: string[]
}

/**
 * Map a Grab `openingHour` payload onto our model.
 *
 * Returns null when the payload is not a usable schedule object, so a malformed
 * Grab response can never be mistaken for "closed every day" and blank the
 * store.
 */
export function fromGrabOpeningHour(raw: unknown): GrabHoursMapping | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null

  const hours: OperatingHours = {}
  const warnings: string[] = []
  let seenKnownDay = false

  for (const day of listDayKeys()) {
    const value = (raw as Record<string, unknown>)[day]
    if (value === undefined) {
      hours[day] = null
      continue
    }
    seenKnownDay = true
    const mapped = mapGrabDay(day, value)
    hours[day] = mapped.day
    warnings.push(...mapped.warnings)
  }

  // An empty object (or one with no day keys at all) is not a schedule.
  if (!seenKnownDay) return null
  // Nor is a schedule with no open day at all. Grab also reports an outlet it
  // has no hours for as every day empty; mirroring that would close our own
  // storefront and checkout over a Grab-side gap, so the mirror is left alone
  // and the caller reports the schedule as unusable.
  if (!listDayKeys().some((day) => hours[day])) return null

  return { hours, warnings }
}

/** Map our hours onto the Grab `openingHour` payload. Closed days send `[]`. */
export function toGrabOpeningHour(
  hours: OperatingHours
): Record<DayKey, GrabStoreHourPeriod[]> {
  const schedule = {} as Record<DayKey, GrabStoreHourPeriod[]>
  for (const day of listDayKeys()) {
    schedule[day] = dayWindows(hours[day]).map((window) => ({
      startTime: window.open,
      endTime: window.close,
    }))
  }
  return schedule
}

/** Whether a Grab schedule already equals ours — used to skip no-op pushes. */
export function grabHoursEqual(
  a: OperatingHours | null | undefined,
  b: OperatingHours | null | undefined
): boolean {
  if (!a || !b) return a === b
  for (const day of listDayKeys()) {
    const left = dayWindows(a[day])
    const right = dayWindows(b[day])
    if (left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) {
      if (left[i].open !== right[i].open) return false
      if (left[i].close !== right[i].close) return false
    }
  }
  return true
}
