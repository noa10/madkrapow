import { describe, expect, it } from 'vitest'
import { isGrabStateAhead } from '@/lib/grabfood/types'

describe('isGrabStateAhead', () => {
  it('advances along the order lifecycle', () => {
    expect(isGrabStateAhead('COLLECTED', 'ACCEPTED')).toBe(true)
    expect(isGrabStateAhead('DELIVERED', 'COLLECTED')).toBe(true)
    expect(isGrabStateAhead('DRIVER_ARRIVED', 'DRIVER_ALLOCATED')).toBe(true)
  })

  it('never regresses on a cached List Orders answer', () => {
    expect(isGrabStateAhead('ACCEPTED', 'COLLECTED')).toBe(false)
    expect(isGrabStateAhead('DRIVER_ARRIVED', 'DELIVERED')).toBe(false)
  })

  it('treats delivered and completed as the same point', () => {
    expect(isGrabStateAhead('COMPLETED', 'DELIVERED')).toBe(false)
    expect(isGrabStateAhead('DELIVERED', 'COMPLETED')).toBe(false)
  })

  it('always records a cancellation, and never leaves it', () => {
    expect(isGrabStateAhead('CANCELLED', 'DELIVERED')).toBe(true)
    expect(isGrabStateAhead('REFUNDED', 'ACCEPTED')).toBe(true)
    expect(isGrabStateAhead('DELIVERED', 'CANCELLED')).toBe(false)
    expect(isGrabStateAhead('COLLECTED', 'FAILED')).toBe(false)
  })

  it('treats legacy TitleCase values as their canonical state', () => {
    expect(isGrabStateAhead('Collected', 'ACCEPTED')).toBe(true)
    expect(isGrabStateAhead('COLLECTED', 'Collected')).toBe(false)
    expect(isGrabStateAhead('Accepted', 'COLLECTED')).toBe(false)
  })

  it('records the first known state over nothing or an unknown one', () => {
    expect(isGrabStateAhead('ACCEPTED', null)).toBe(true)
    expect(isGrabStateAhead('ACCEPTED', '')).toBe(true)
    expect(isGrabStateAhead('ACCEPTED', 'SOMETHING_NEW')).toBe(true)
  })

  it('does not overwrite a ranked state with an unknown one', () => {
    expect(isGrabStateAhead('SOMETHING_NEW', 'COLLECTED')).toBe(false)
  })
})
