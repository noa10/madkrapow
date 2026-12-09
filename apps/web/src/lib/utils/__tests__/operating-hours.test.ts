import { describe, expect, it } from 'vitest'
import {
  formatNextOpenTime,
  formatTodayHours,
  getStoreStatus,
  getStoreTime,
  normalizeOperatingHours,
  storeWallClockToInstant,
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
