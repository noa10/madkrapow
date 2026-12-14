import { STORE_TIME_ZONE } from '@/lib/utils/operating-hours'

export type DatePreset =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'last30days'
  | 'thisWeek'
  | 'thisMonth'
  | 'custom'

export const reportPaymentLabels = {
  cash: 'Cash',
  qr_pay: 'QR payment',
  stripe: 'Stripe (Card/GrabPay/FPX)',
  billplz: 'Billplz (FPX)',
  grabfood: 'GrabFood',
  foodpanda: 'foodpanda',
  shopeefood: 'ShopeeFood',
  other: 'Other',
  mixed: 'Mixed payment',
  unknown: 'Unknown',
} as const

export type ReportPaymentMethod = keyof typeof reportPaymentLabels

export function paymentReportLabel(method: string): string {
  return Object.hasOwn(reportPaymentLabels, method)
    ? reportPaymentLabels[method as ReportPaymentMethod]
    : reportPaymentLabels.unknown
}

const businessDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: STORE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
})
const businessDateTimeFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: STORE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function malaysiaReportDate(instant: Date): string {
  const p = Object.fromEntries(businessDateFormat.formatToParts(instant).map(({ type, value }) => [type, value]))
  return `${p.year}-${p.month}-${p.day}`
}

export function malaysiaReportDateTime(instant: string): string {
  const p = Object.fromEntries(businessDateTimeFormat.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
}

export function isReportCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (date.startsWith('0000-') || date.startsWith('9999-'))) return false
  const parsed = new Date(`${date}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function shiftDate(calendarDate: string, days: number): string {
  // These are calendar calculations on a synthetic UTC midnight, not sale instants.
  const date = new Date(`${calendarDate}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function salesReportRange(
  preset: DatePreset, now = new Date(), customStart?: string, customEnd?: string,
): { startISO: string; endISOExclusive: string } {
  const today = malaysiaReportDate(now)
  let first = today
  let endExclusive = shiftDate(today, 1)

  switch (preset) {
    case 'yesterday':
      first = shiftDate(today, -1)
      endExclusive = today
      break
    case 'last7days': first = shiftDate(today, -6); break
    case 'last30days': first = shiftDate(today, -29); break
    case 'thisWeek': {
      const dow = new Date(`${today}T00:00:00.000Z`).getUTCDay()
      first = shiftDate(today, -((dow + 6) % 7))
      endExclusive = shiftDate(first, 7)
      break
    }
    case 'thisMonth': {
      first = `${today.slice(0, 7)}-01`
      const nextMonth = new Date(`${first}T00:00:00.000Z`)
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
      endExclusive = nextMonth.toISOString().slice(0, 10)
      break
    }
    case 'custom':
      first = customStart ?? customEnd ?? today
      const last = customEnd ?? customStart ?? today
      if (!isReportCalendarDate(first) || !isReportCalendarDate(last) || first > last) {
        throw new RangeError('Invalid report date range')
      }
      endExclusive = shiftDate(last, 1)
      break
  }

  // Malaysia dates relevant to the POS use UTC+08 throughout the year. Use
  // the next midnight exclusively so sub-millisecond sales are not dropped.
  return {
    startISO: new Date(`${first}T00:00:00+08:00`).toISOString(),
    endISOExclusive: new Date(`${endExclusive}T00:00:00+08:00`).toISOString(),
  }
}
