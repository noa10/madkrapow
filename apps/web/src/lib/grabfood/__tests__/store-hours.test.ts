import { describe, expect, it } from 'vitest'

import {
  mapGrabDay,
  fromGrabOpeningHour,
  grabHoursEqual,
  toGrabOpeningHour,
} from '../store-hours'

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '23:00' },
  sat: { open: '11:00', close: '23:00' },
  sun: null,
}

describe('mapGrabDay', () => {
  it('reads a single Grab window straight through', () => {
    const result = mapGrabDay('mon', [
      { startTime: '11:00', endTime: '22:00' },
    ])

    expect(result).toEqual({ day: { open: '11:00', close: '22:00' }, warnings: [] })
  })

  it('treats an empty day as closed, without warning', () => {
    expect(mapGrabDay('sun', [])).toEqual({ day: null, warnings: [] })
  })

  it('merges touching periods into one window', () => {
    const result = mapGrabDay('fri', [
      { startTime: '11:00', endTime: '15:00' },
      { startTime: '15:00', endTime: '23:00' },
    ])

    expect(result).toEqual({ day: { open: '11:00', close: '23:00' }, warnings: [] })
  })

  it('keeps both windows of a lunch and dinner split', () => {
    const result = mapGrabDay('sat', [
      { startTime: '11:00', endTime: '15:00' },
      { startTime: '17:00', endTime: '23:00' },
    ])

    expect(result).toEqual({
      day: { open: '11:00', close: '15:00', open2: '17:00', close2: '23:00' },
      warnings: [],
    })
  })

  it('keeps the first two of three windows and warns about the rest', () => {
    const result = mapGrabDay('sun', [
      { startTime: '08:00', endTime: '11:00' },
      { startTime: '12:00', endTime: '15:00' },
      { startTime: '17:00', endTime: '22:00' },
    ])

    expect(result.day).toEqual({
      open: '08:00',
      close: '11:00',
      open2: '12:00',
      close2: '15:00',
    })
    expect(result.warnings).toEqual([
      'Sunday has 3 separate Grab windows; the mirror only covers 08:00-11:00 and 12:00-15:00.',
    ])
  })

  it('sorts periods before merging, since Grab may not', () => {
    const result = mapGrabDay('tue', [
      { startTime: '18:00', endTime: '22:00' },
      { startTime: '11:00', endTime: '18:00' },
    ])

    expect(result.day).toEqual({ open: '11:00', close: '22:00' })
    expect(result.warnings).toEqual([])
  })

  it('maps an end-of-day 24:00 to 23:59 so the model holds it', () => {
    const result = mapGrabDay('wed', [
      { startTime: '11:00', endTime: '24:00' },
    ])

    expect(result.day).toEqual({ open: '11:00', close: '23:59' })
  })

  it('drops malformed and inverted periods instead of trusting them', () => {
    const result = mapGrabDay('thu', [
      { startTime: '22:00', endTime: '11:00' },
      { startTime: 'not-a-time', endTime: '22:00' },
      'nonsense',
      { startTime: '11:00', endTime: '22:00' },
    ])

    expect(result).toEqual({ day: { open: '11:00', close: '22:00' }, warnings: [] })
  })
})

describe('fromGrabOpeningHour', () => {
  it('maps a full week, closed days included', () => {
    const raw = {
      mon: [{ startTime: '11:00', endTime: '22:00' }],
      tue: [{ startTime: '11:00', endTime: '22:00' }],
      wed: [{ startTime: '11:00', endTime: '22:00' }],
      thu: [{ startTime: '11:00', endTime: '22:00' }],
      fri: [{ startTime: '11:00', endTime: '23:00' }],
      sat: [{ startTime: '11:00', endTime: '23:00' }],
      sun: [],
    }

    expect(fromGrabOpeningHour(raw)).toEqual({ hours: HOURS, warnings: [] })
  })

  it('reads a missing day as closed rather than open', () => {
    const result = fromGrabOpeningHour({
      mon: [{ startTime: '11:00', endTime: '22:00' }],
    })

    expect(result?.hours.mon).toEqual({ open: '11:00', close: '22:00' })
    expect(result?.hours.tue).toBeNull()
    expect(result?.hours.sun).toBeNull()
  })

  it('refuses payloads that are not a schedule', () => {
    // A malformed Grab reply must never be read as "closed every day".
    expect(fromGrabOpeningHour(null)).toBeNull()
    expect(fromGrabOpeningHour('closed')).toBeNull()
    expect(fromGrabOpeningHour([])).toBeNull()
    expect(fromGrabOpeningHour({})).toBeNull()
    expect(fromGrabOpeningHour({ startTime: '11:00' })).toBeNull()
  })

  it('refuses a schedule with no open day', () => {
    // An outlet Grab holds no hours for reports every day empty. Mirroring that
    // would close our storefront and checkout over a Grab-side gap.
    expect(
      fromGrabOpeningHour({ mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] })
    ).toBeNull()
    expect(fromGrabOpeningHour({ mon: [], tue: [] })).toBeNull()
  })

  it('mirrors a lunch and dinner split without a warning', () => {
    const result = fromGrabOpeningHour({
      mon: [
        { startTime: '11:00', endTime: '15:00' },
        { startTime: '17:00', endTime: '23:00' },
      ],
    })

    expect(result?.hours.mon).toEqual({
      open: '11:00',
      close: '15:00',
      open2: '17:00',
      close2: '23:00',
    })
    expect(result?.warnings).toEqual([])
  })
})

describe('toGrabOpeningHour', () => {
  it('sends one period per open day and an empty array when closed', () => {
    const schedule = toGrabOpeningHour(HOURS)

    expect(Object.keys(schedule)).toEqual(WEEK)
    expect(schedule.mon).toEqual([{ startTime: '11:00', endTime: '22:00' }])
    expect(schedule.sun).toEqual([])
  })

  it('sends both periods of a split day', () => {
    const schedule = toGrabOpeningHour({
      ...HOURS,
      mon: { open: '11:00', close: '15:00', open2: '17:00', close2: '22:00' },
    })

    expect(schedule.mon).toEqual([
      { startTime: '11:00', endTime: '15:00' },
      { startTime: '17:00', endTime: '22:00' },
    ])
  })

  it('drops a malformed second window instead of sending it', () => {
    const schedule = toGrabOpeningHour({
      ...HOURS,
      mon: { open: '11:00', close: '22:00', open2: '20:00', close2: '19:00' },
    })

    expect(schedule.mon).toEqual([{ startTime: '11:00', endTime: '22:00' }])
  })
})

describe('grabHoursEqual', () => {
  it('ignores key order and absent trailing days', () => {
    expect(grabHoursEqual(HOURS, { ...HOURS })).toBe(true)
    expect(
      grabHoursEqual({ mon: { open: '11:00', close: '22:00' } }, {
        mon: { open: '11:00', close: '22:00' },
      })
    ).toBe(true)
  })

  it('notices a changed time, an opened day and a closed day', () => {
    expect(
      grabHoursEqual(HOURS, {
        ...HOURS,
        fri: { open: '11:00', close: '22:00' },
      })
    ).toBe(false)
    expect(grabHoursEqual(HOURS, { ...HOURS, sun: { open: '11:00', close: '18:00' } })).toBe(false)
    expect(grabHoursEqual(HOURS, { ...HOURS, mon: null })).toBe(false)
  })

  it('treats null and undefined alike', () => {
    expect(grabHoursEqual(null, null)).toBe(true)
    expect(grabHoursEqual(null, HOURS)).toBe(false)
  })

  it('compares the second window of a split day', () => {
    const split = {
      ...HOURS,
      mon: { open: '11:00', close: '15:00', open2: '17:00', close2: '22:00' },
    }

    expect(
      grabHoursEqual(split, {
        ...HOURS,
        mon: { open: '11:00', close: '15:00', open2: '17:00', close2: '22:00' },
      })
    ).toBe(true)
    expect(
      grabHoursEqual(split, {
        ...HOURS,
        mon: { open: '11:00', close: '15:00', open2: '18:00', close2: '22:00' },
      })
    ).toBe(false)
    // Dropping the dinner window makes the day different again.
    expect(grabHoursEqual(split, HOURS)).toBe(false)
  })
})
