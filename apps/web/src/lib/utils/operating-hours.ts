/**
 * Store operating hours.
 *
 * Hours are wall-clock times in the store's own timezone (Asia/Kuala_Lumpur),
 * never server or device time. Production runs in UTC+8 today, but previews,
 * local dev and staff devices may not, and an order must close at the same
 * minute everywhere.
 *
 * A day is either missing/`null` (closed all day) or one or two service
 * windows. The first window is `open`/`close`; a split day (lunch, a break,
 * then dinner) adds an optional `open2`/`close2` after `close`. Every window
 * must have `open < close`, and the second must start at or after the first
 * closes. Overnight windows (`close <= open`) are not supported and read as
 * closed; the admin API rejects them so they are never stored.
 *
 * Release compatibility: the extra keys are additive, so a client that only
 * knows `open`/`close` still reads the first window and never crashes on the
 * second. Readers that do understand them must use `dayWindows`, which ignores
 * a malformed second window instead of closing a day that is still open.
 */
export const STORE_TIME_ZONE = 'Asia/Kuala_Lumpur'

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export interface DayHours {
  open: string
  close: string
  /** Second service window, e.g. dinner after a lunch break. */
  open2?: string
  close2?: string
}

/** One contiguous service window. */
export interface DayWindow {
  open: string
  close: string
}

export type OperatingHours = Partial<Record<DayKey, DayHours | null>>

export interface NextOpen {
  day: string
  time: string
  date: Date
  /** 0 = later today, 1 = tomorrow, … */
  daysAway: number
}

export interface StoreStatus {
  isOpen: boolean
  /** Today's window in store time, when the day has one. */
  today?: DayHours | null
  nextOpen?: NextOpen
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

const DAY_NAMES: Record<DayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}

const DAY_SHORT_NAMES: Record<DayKey, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

const DAY_ORDER: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

/**
 * Kuala Lumpur is a fixed UTC+8 with no daylight saving, so a wall-clock time
 * can be converted to an instant with a constant offset.
 */
export const STORE_UTC_OFFSET_HOURS = 8

const STORE_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: STORE_TIME_ZONE,
  weekday: 'short',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function isValidTimeString(value: unknown): value is string {
  return typeof value === 'string' && TIME_PATTERN.test(value)
}

/** Minutes since midnight for a valid `HH:MM`, or null when malformed. */
export function timeToMinutes(value: string): number | null {
  if (!isValidTimeString(value)) return null
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

/**
 * A day window is only usable when both times parse and open < close.
 * Overnight windows are not supported; they read as closed.
 */
export function isValidDayHours(value: unknown): value is DayHours {
  if (!value || typeof value !== 'object') return false
  const { open, close } = value as Partial<DayHours>
  if (!isValidTimeString(open) || !isValidTimeString(close)) return false
  return timeToMinutes(open)! < timeToMinutes(close)!
}

/**
 * A second window is only usable when both times parse, it does not overlap
 * the first window and `open2 < close2`. A day with one window is valid too.
 */
/**
 * True when a day carries a second window that can be used as-is.
 *
 * A day with no second window returns false, so callers can spread the result
 * into a `DayHours` without writing `undefined` keys into stored JSONB.
 */
export function isValidSecondWindow(value: unknown): value is DayHours {
  if (!isValidDayHours(value)) return false
  const { close, open2, close2 } = value
  if (!isValidTimeString(open2) || !isValidTimeString(close2)) return false
  const secondOpen = timeToMinutes(open2)!
  return secondOpen >= timeToMinutes(close)! && secondOpen < timeToMinutes(close2)!
}

/**
 * Every usable service window for a day, in order: lunch then dinner for a
 * split day. A malformed second window is dropped rather than closing a day
 * whose first window is still valid.
 */
export function dayWindows(day: DayHours | null | undefined): DayWindow[] {
  if (!isValidDayHours(day)) return []
  const windows: DayWindow[] = [{ open: day.open, close: day.close }]
  if (isValidSecondWindow(day)) {
    windows.push({ open: day.open2!, close: day.close2! })
  }
  return windows
}

/** True when the store-wall-clock minute falls inside one of the windows. */
export function isOpenAtMinutes(
  windows: DayWindow[],
  minutes: number
): boolean {
  return windows.some(
    (window) =>
      minutes >= timeToMinutes(window.open)! &&
      minutes < timeToMinutes(window.close)!
  )
}

/** "11:00 - 15:00, 17:00 - 22:00" for a day, one entry per window. */
export function formatWindows(day: DayHours): string {
  return dayWindows(day)
    .map((window) => `${window.open} - ${window.close}`)
    .join(', ')
}

/** "11:00 AM" for a valid `HH:MM`; malformed values are returned unchanged. */
export function formatTime12h(value: string): string {
  const minutes = timeToMinutes(value)
  if (minutes === null) return value

  const hours = Math.floor(minutes / 60)
  const suffix = hours < 12 ? 'AM' : 'PM'
  const displayHour = hours % 12 === 0 ? 12 : hours % 12
  return `${displayHour}:${String(minutes % 60).padStart(2, '0')} ${suffix}`
}

/**
 * Friendly day summary for the admin UI: "11:00 AM – 3:00 PM ·
 * 5:00 PM – 10:00 PM", or "Closed" when the day has no usable window.
 */
export function formatDayHours12h(day: DayHours | null | undefined): string {
  const windows = dayWindows(day)
  if (windows.length === 0) return 'Closed'
  return windows
    .map(
      (window) => `${formatTime12h(window.open)} – ${formatTime12h(window.close)}`
    )
    .join(' · ')
}

/**
 * A comparable signature for grouping days. It deliberately ignores a
 * malformed second window, matching what customers actually see.
 */
function dayHoursSignature(day: DayHours | null | undefined): string {
  const windows = dayWindows(day)
  if (windows.length === 0) return 'closed'
  return windows.map((window) => `${window.open}-${window.close}`).join('|')
}

/** True when two days have the same usable service windows. */
export function sameDayHours(
  a: DayHours | null | undefined,
  b: DayHours | null | undefined
): boolean {
  return dayHoursSignature(a) === dayHoursSignature(b)
}

/** "Monday", "Mon – Thu", "Sat – Sun" or "Every day". */
export function formatDayRange(days: DayKey[]): string {
  if (days.length === 0) return ''
  if (days.length === 1) return DAY_NAMES[days[0]]
  if (days.length === 7) return 'Every day'
  return `${DAY_SHORT_NAMES[days[0]]} – ${DAY_SHORT_NAMES[days[days.length - 1]]}`
}

export interface OperatingHoursGroup {
  days: DayKey[]
  label: string
  hours: DayHours | null
}

/**
 * Collapse consecutive days with the same hours into Grab-style groups:
 * Monday–Thursday together, Friday alone, Saturday–Sunday together.
 */
export function groupOperatingHours(
  operatingHours: OperatingHours
): OperatingHoursGroup[] {
  const groups: OperatingHoursGroup[] = []

  for (const day of DAY_ORDER) {
    const value = operatingHours[day] ?? null
    const last = groups[groups.length - 1]
    if (last && sameDayHours(last.hours, value)) {
      last.days.push(day)
      last.label = formatDayRange(last.days)
    } else {
      groups.push({ days: [day], label: DAY_NAMES[day], hours: value })
    }
  }

  return groups
}

/** Copy the seven-day map without sharing nested objects. */
export function cloneOperatingHours(hours: OperatingHours): OperatingHours {
  const copy: OperatingHours = {}
  for (const day of DAY_ORDER) {
    const value = hours[day]
    copy[day] = value
      ? {
          open: value.open,
          close: value.close,
          ...(isValidSecondWindow(value)
            ? { open2: value.open2, close2: value.close2 }
            : {}),
        }
      : null
  }
  return copy
}

/** True when every day has the same usable windows. */
export function operatingHoursEqual(
  a: OperatingHours,
  b: OperatingHours
): boolean {
  return DAY_ORDER.every((day) => sameDayHours(a[day], b[day]))
}

/** The window containing `minutes` today, if the store is open. */
export function findCurrentWindow(
  day: DayHours | null | undefined,
  minutes: number
): DayWindow | undefined {
  return dayWindows(day).find((window) => {
    const open = timeToMinutes(window.open)!
    const close = timeToMinutes(window.close)!
    return minutes >= open && minutes < close
  })
}

/** The next window that has not opened yet today. */
export function findNextWindowToday(
  day: DayHours | null | undefined,
  minutes: number
): DayWindow | undefined {
  return dayWindows(day).find(
    (window) => timeToMinutes(window.open)! > minutes
  )
}

export interface StoreTime {
  day: DayKey
  /** 0-based, like `Date#getMonth`. */
  month: number
  dayOfMonth: number
  year: number
  minutes: number
}

/** Store wall-clock day and minutes since midnight for an instant. */
export function getStoreTime(now: Date = new Date()): StoreTime {
  const parts = STORE_TIME_FORMATTER.formatToParts(now)
  const value = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? ''
  const weekday = value('weekday')
  const hour = Number(value('hour') ?? 0)
  const minute = Number(value('minute') ?? 0)
  return {
    day: weekday.slice(0, 3).toLowerCase() as DayKey,
    month: Number(value('month') ?? 1) - 1,
    dayOfMonth: Number(value('day') ?? 1),
    year: Number(value('year') ?? 1970),
    minutes: hour * 60 + minute,
  }
}

/** Instant for a store wall-clock date and `HH:MM` time. */
export function storeWallClockToInstant(
  date: Pick<StoreTime, 'year' | 'month' | 'dayOfMonth'>,
  time: string
): Date {
  const [hours, minutes] = time.split(':').map(Number)
  return new Date(
    Date.UTC(
      date.year,
      date.month,
      date.dayOfMonth,
      hours - STORE_UTC_OFFSET_HOURS,
      minutes
    )
  )
}

function getNextOpen(
  operatingHours: OperatingHours,
  now: Date,
  today: DayHours | null,
  currentMinutes: number
): NextOpen | undefined {
  // Later today is the nearest next open when no window has started yet, or
  // when the store is on the break between a lunch and a dinner window.
  if (today) {
    const upcoming = dayWindows(today).find(
      (window) => timeToMinutes(window.open)! > currentMinutes
    )
    if (upcoming) {
      return {
        day: DAY_NAMES[getStoreTime(now).day],
        time: upcoming.open,
        date: now,
        daysAway: 0,
      }
    }
  }

  // KL has no DST, so a 24-hour step keeps the same wall-clock time.
  for (let i = 1; i <= 7; i++) {
    const candidate = new Date(now.getTime() + i * 24 * 60 * 60 * 1000)
    const { day } = getStoreTime(candidate)
    const [first] = dayWindows(operatingHours[day])
    if (first) {
      return {
        day: DAY_NAMES[day],
        time: first.open,
        date: candidate,
        daysAway: i,
      }
    }
  }

  return undefined
}

/**
 * Full store status in store time: open now, today's window and the next
 * opening. A missing hours map or an invalid day reads as closed.
 */
export function getStoreStatus(
  operatingHours: OperatingHours | null | undefined,
  now: Date = new Date()
): StoreStatus {
  if (!operatingHours) {
    return { isOpen: false, today: null }
  }

  const { day, minutes } = getStoreTime(now)
  const today = operatingHours[day] ?? null
  const validToday = isValidDayHours(today) ? today : null

  if (isOpenAtMinutes(dayWindows(validToday), minutes)) {
    return { isOpen: true, today: validToday }
  }

  return {
    isOpen: false,
    today: validToday,
    nextOpen: getNextOpen(operatingHours, now, validToday, minutes),
  }
}

/** Backward-compatible alias used by the storefront banner. */
export function isStoreOpen(
  operatingHours: OperatingHours | null,
  now: Date = new Date()
): StoreStatus {
  return getStoreStatus(operatingHours, now)
}

/** "11:00 - 15:00, 17:00 - 22:00" for today, or null when closed today. */
export function formatTodayHours(
  operatingHours: OperatingHours | null | undefined,
  now: Date = new Date()
): string | null {
  const status = getStoreStatus(operatingHours, now)
  return status.today ? formatWindows(status.today) : null
}

export function formatNextOpenTime(nextOpen: NextOpen | undefined): string {
  if (!nextOpen) return ''

  const dayPrefix =
    nextOpen.daysAway === 0
      ? 'Today'
      : nextOpen.daysAway === 1
        ? 'Tomorrow'
        : nextOpen.day

  return `${dayPrefix} at ${nextOpen.time}`
}

/** "Opens today at 11:00 AM", used by the compact status row. */
export function formatNextOpen12h(nextOpen: NextOpen | undefined): string {
  if (!nextOpen) return ''

  const dayPrefix =
    nextOpen.daysAway === 0
      ? 'today'
      : nextOpen.daysAway === 1
        ? 'tomorrow'
        : nextOpen.day

  return `Opens ${dayPrefix} at ${formatTime12h(nextOpen.time)}`
}

/** Day keys in display order, for the admin editor. */
export function listDayKeys(): DayKey[] {
  return [...DAY_ORDER]
}

/**
 * Normalize a JSONB `operating_hours` value into all seven days. A missing
 * or invalid day (including an open >= close overnight window) becomes `null`,
 * which the storefront reads as closed. A valid second window is kept, so
 * re-saving hours never drops a lunch/dinner split.
 */
export function normalizeOperatingHours(value: unknown): OperatingHours {
  const raw =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {}
  const normalized: OperatingHours = {}

  for (const day of DAY_ORDER) {
    const dayHours = raw[day]
    normalized[day] = isValidDayHours(dayHours)
      ? {
          open: dayHours.open,
          close: dayHours.close,
          ...(isValidSecondWindow(dayHours)
            ? { open2: dayHours.open2, close2: dayHours.close2 }
            : {}),
        }
      : null
  }

  return normalized
}

export function formatDayName(day: DayKey): string {
  return DAY_NAMES[day]
}
