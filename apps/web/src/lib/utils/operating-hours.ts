/**
 * Store operating hours.
 *
 * Hours are wall-clock times in the store's own timezone (Asia/Kuala_Lumpur),
 * never server or device time. Production runs in UTC+8 today, but previews,
 * local dev and staff devices may not, and an order must close at the same
 * minute everywhere.
 *
 * A day is either missing/`null` (closed all day) or a window with
 * `open < close`. Overnight windows (`close <= open`) are not supported and
 * read as closed; the admin API rejects them so they are never stored.
 */
export const STORE_TIME_ZONE = 'Asia/Kuala_Lumpur'

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export interface DayHours {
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
  // Later today is the nearest next open when the window has not started.
  if (today && isValidDayHours(today)) {
    const openMinutes = timeToMinutes(today.open)!
    if (currentMinutes < openMinutes) {
      return {
        day: DAY_NAMES[getStoreTime(now).day],
        time: today.open,
        date: now,
        daysAway: 0,
      }
    }
  }

  // KL has no DST, so a 24-hour step keeps the same wall-clock time.
  for (let i = 1; i <= 7; i++) {
    const candidate = new Date(now.getTime() + i * 24 * 60 * 60 * 1000)
    const { day } = getStoreTime(candidate)
    const dayHours = operatingHours[day]
    if (isValidDayHours(dayHours)) {
      return {
        day: DAY_NAMES[day],
        time: dayHours.open,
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

  if (validToday) {
    const openMinutes = timeToMinutes(validToday.open)!
    const closeMinutes = timeToMinutes(validToday.close)!
    if (minutes >= openMinutes && minutes < closeMinutes) {
      return { isOpen: true, today: validToday }
    }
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

/** "11:00 - 22:00" for today in store time, or null when closed today. */
export function formatTodayHours(
  operatingHours: OperatingHours | null | undefined,
  now: Date = new Date()
): string | null {
  const status = getStoreStatus(operatingHours, now)
  return status.today ? `${status.today.open} - ${status.today.close}` : null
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

/** Day keys in display order, for the admin editor. */
export function listDayKeys(): DayKey[] {
  return [...DAY_ORDER]
}

/**
 * Normalize a JSONB `operating_hours` value into all seven days. A missing
 * or invalid day (including an open >= close overnight window) becomes `null`,
 * which the storefront reads as closed.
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
      ? { open: dayHours.open, close: dayHours.close }
      : null
  }

  return normalized
}

export function formatDayName(day: DayKey): string {
  return DAY_NAMES[day]
}
