import { describe, expect, it } from 'vitest'
import {
  cloneOperatingHours,
  findCurrentWindow,
  findNextWindowToday,
  formatDayHours12h,
  formatDayRange,
  formatNextOpenTime,
  formatNextOpen12h,
  formatTodayHours,
  getStoreStatus,
  getStoreTime,
  groupOperatingHours,
  normalizeOperatingHours,
  operatingHoursEqual,
  sameDayHours,
  storeWallClockToInstant,
  formatTime12h,
} from '../operating-hours'

const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '22:00' },
  sat: { open: '11:00', close: '22:00' },
  sun: { open: '11:00', close: '22:00' },
}

describe('getStoreTime', () => {
  it('reads Kuala Lumpur wall-clock time, not server time', () => {
    // Wednesday 2026-12-09 03:00 UTC = 11:00 in Kuala Lumpur.
    expect(getStoreTime(new Date('2026-12-09T03:00:00Z'))).toEqual({
      year: 2026,
      month: 11,
      dayOfMonth: 9,
      day: 'wed',
      minutes: 11 * 60,
    })
  })
})

describe('storeWallClockToInstant', () => {
  it('maps a store wall-clock slot to the matching UTC instant', () => {
    expect(
      storeWallClockToInstant(
        { year: 2026, month: 11, dayOfMonth: 9 },
        '22:00'
      ).toISOString()
    ).toBe('2026-12-09T14:00:00.000Z')
  })
})

describe('getStoreStatus', () => {
  it('is open at 11:00 Kuala Lumpur time', () => {
    expect(getStoreStatus(HOURS, new Date('2026-12-09T03:00:00Z'))).toEqual({
      isOpen: true,
      today: { open: '11:00', close: '22:00' },
    })
  })

  it('closes at 22:00 Kuala Lumpur time even when the server clock says otherwise', () => {
    const status = getStoreStatus(HOURS, new Date('2026-12-09T14:00:00Z'))
    expect(status.isOpen).toBe(false)
    expect(status.nextOpen?.time).toBe('11:00')
  })

  it('closes when a day has no hours configured', () => {
    const status = getStoreStatus(
      { ...HOURS, wed: null },
      new Date('2026-12-09T04:00:00Z')
    )
    expect(status.isOpen).toBe(false)
    expect(status.nextOpen?.daysAway).toBe(1)
  })

  it('treats a missing hours map as closed', () => {
    expect(getStoreStatus(null, new Date('2026-12-09T04:00:00Z'))).toEqual({
      isOpen: false,
      today: null,
    })
  })
})

describe('formatNextOpenTime', () => {
  it('labels today, tomorrow and later openings', () => {
    expect(
      formatNextOpenTime({
        day: 'Wednesday',
        time: '11:00',
        date: new Date(),
        daysAway: 0,
      })
    ).toBe('Today at 11:00')
    expect(
      formatNextOpenTime({
        day: 'Thursday',
        time: '11:00',
        date: new Date(),
        daysAway: 1,
      })
    ).toBe('Tomorrow at 11:00')
    expect(
      formatNextOpenTime({
        day: 'Friday',
        time: '11:00',
        date: new Date(),
        daysAway: 2,
      })
    ).toBe('Friday at 11:00')
  })

  it('returns an empty label without a next opening', () => {
    expect(formatNextOpenTime(undefined)).toBe('')
  })
})

describe('formatTodayHours', () => {
  it('formats the current day window', () => {
    expect(
      formatTodayHours(HOURS, new Date('2026-12-09T03:00:00Z'))
    ).toBe('11:00 - 22:00')
  })

  it('returns null on a closed day', () => {
    expect(
      formatTodayHours(
        { ...HOURS, wed: null },
        new Date('2026-12-09T03:00:00Z')
      )
    ).toBeNull()
  })
})

describe('normalizeOperatingHours', () => {
  it('keeps valid days and nulls missing or malformed ones', () => {
    expect(
      normalizeOperatingHours({
        mon: { open: '11:00', close: '22:00' },
        tue: { open: '22:00', close: '11:00' },
        wed: { open: '25:00', close: '22:00' },
        thu: 'nope',
      })
    ).toEqual({
      mon: { open: '11:00', close: '22:00' },
      tue: null,
      wed: null,
      thu: null,
      fri: null,
      sat: null,
      sun: null,
    })
  })
})

describe('formatTime12h', () => {
  it('formats midnight, noon and evening times', () => {
    expect(formatTime12h('00:00')).toBe('12:00 AM')
    expect(formatTime12h('11:00')).toBe('11:00 AM')
    expect(formatTime12h('12:00')).toBe('12:00 PM')
    expect(formatTime12h('22:05')).toBe('10:05 PM')
  })

  it('leaves malformed values unchanged', () => {
    expect(formatTime12h('25:00')).toBe('25:00')
  })
})

describe('formatDayHours12h', () => {
  it('formats one or two windows with en dashes', () => {
    expect(formatDayHours12h({ open: '11:00', close: '15:00' })).toBe(
      '11:00 AM – 3:00 PM'
    )
    expect(
      formatDayHours12h({
        open: '11:00',
        close: '15:00',
        open2: '17:00',
        close2: '22:00',
      })
    ).toBe('11:00 AM – 3:00 PM · 5:00 PM – 10:00 PM')
  })

  it('shows closed days and drops a malformed second window', () => {
    expect(formatDayHours12h(null)).toBe('Closed')
    expect(
      formatDayHours12h({
        open: '11:00',
        close: '15:00',
        open2: '14:00',
        close2: '17:00',
      })
    ).toBe('11:00 AM – 3:00 PM')
  })
})

describe('groupOperatingHours', () => {
  it('groups consecutive days with the same hours', () => {
    const hours = {
      mon: { open: '11:00', close: '22:00' },
      tue: { open: '11:00', close: '22:00' },
      wed: { open: '11:00', close: '22:00' },
      thu: { open: '11:00', close: '22:00' },
      fri: { open: '11:00', close: '12:30', open2: '17:00', close2: '22:00' },
      sat: { open: '11:00', close: '22:00' },
      sun: { open: '11:00', close: '22:00' },
    }

    expect(groupOperatingHours(hours)).toEqual([
      {
        days: ['mon', 'tue', 'wed', 'thu'],
        label: 'Mon – Thu',
        hours: hours.mon,
      },
      {
        days: ['fri'],
        label: 'Friday',
        hours: hours.fri,
      },
      {
        days: ['sat', 'sun'],
        label: 'Sat – Sun',
        hours: hours.sat,
      },
    ])
  })

  it('groups all closed days together and labels every day', () => {
    expect(groupOperatingHours({})).toEqual([
      {
        days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        label: 'Every day',
        hours: null,
      },
    ])
  })
})

describe('formatDayRange', () => {
  it('handles single days, ranges and a full week', () => {
    expect(formatDayRange(['fri'])).toBe('Friday')
    expect(formatDayRange(['mon', 'tue', 'wed', 'thu'])).toBe('Mon – Thu')
    expect(formatDayRange(['sat', 'sun'])).toBe('Sat – Sun')
    expect(formatDayRange(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])).toBe(
      'Every day'
    )
  })
})

describe('operating hour comparisons', () => {
  it('compares usable windows and ignores a malformed second window', () => {
    expect(
      sameDayHours(
        { open: '11:00', close: '22:00' },
        { open: '11:00', close: '22:00', open2: '21:00', close2: '23:00' }
      )
    ).toBe(true)
    expect(
      sameDayHours(
        { open: '11:00', close: '22:00' },
        { open: '11:00', close: '21:00' }
      )
    ).toBe(false)
  })

  it('clones and compares complete maps', () => {
    const cloned = cloneOperatingHours(HOURS)
    expect(cloned).toEqual(HOURS)
    expect(cloned.mon).not.toBe(HOURS.mon)
    expect(operatingHoursEqual(cloned, HOURS)).toBe(true)
    expect(
      operatingHoursEqual(cloned, { ...HOURS, sun: null })
    ).toBe(false)
  })
})

describe('current and upcoming windows', () => {
  it('finds the lunch window and the next dinner window', () => {
    const split = {
      open: '11:00',
      close: '15:00',
      open2: '17:00',
      close2: '22:00',
    }
    expect(findCurrentWindow(split, 12 * 60)).toEqual({
      open: '11:00',
      close: '15:00',
    })
    expect(findCurrentWindow(split, 16 * 60)).toBeUndefined()
    expect(findNextWindowToday(split, 12 * 60)).toEqual({
      open: '17:00',
      close: '22:00',
    })
  })
})

describe('formatNextOpen12h', () => {
  it('formats the next opening in 12-hour time', () => {
    expect(
      formatNextOpen12h({
        day: 'Wednesday',
        time: '11:00',
        date: new Date(),
        daysAway: 0,
      })
    ).toBe('Opens today at 11:00 AM')
    expect(
      formatNextOpen12h({
        day: 'Thursday',
        time: '17:00',
        date: new Date(),
        daysAway: 1,
      })
    ).toBe('Opens tomorrow at 5:00 PM')
    expect(
      formatNextOpen12h({
        day: 'Friday',
        time: '11:00',
        date: new Date(),
        daysAway: 2,
      })
    ).toBe('Opens Friday at 11:00 AM')
  })
})
