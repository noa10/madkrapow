import { describe, expect, it } from 'vitest'
import {
  isKitchenActive,
  isKitchenTicketVisible,
  KITCHEN_AUTO_HIDE_AFTER_MINUTES,
  KITCHEN_QUEUE_OR_FILTER,
} from '../kitchen'
import { generateOrderNumber } from '../order-number'

describe('isKitchenActive', () => {
  it('includes the kitchen working statuses', () => {
    for (const status of ['paid', 'accepted', 'preparing', 'ready']) {
      expect(isKitchenActive({ status })).toBe(true)
    }
  })

  it('includes pending dine-in table orders so the kitchen starts immediately', () => {
    expect(isKitchenActive({ status: 'pending', delivery_type: 'dine_in' })).toBe(true)
  })

  it('includes pending POS counter orders (pay-later, including take-away)', () => {
    expect(
      isKitchenActive({ status: 'pending', delivery_type: 'self_pickup', source: 'counter' })
    ).toBe(true)
    expect(
      isKitchenActive({ status: 'pending', delivery_type: 'dine_in', source: 'counter' })
    ).toBe(true)
  })

  it('excludes abandoned web checkouts', () => {
    expect(isKitchenActive({ status: 'pending', delivery_type: 'delivery' })).toBe(false)
    expect(isKitchenActive({ status: 'pending', delivery_type: 'self_pickup' })).toBe(false)
    expect(
      isKitchenActive({ status: 'pending', delivery_type: 'delivery', source: 'web' })
    ).toBe(false)
    expect(isKitchenActive({ status: 'pending' })).toBe(false)
  })

  it('keeps delivered counter pickups in the queue until kitchen ready', () => {
    const pickup = { status: 'delivered', source: 'counter', delivery_type: 'self_pickup' }
    expect(isKitchenActive({ ...pickup, kitchen_status: 'paid' })).toBe(true)
    expect(isKitchenActive({ ...pickup, kitchen_status: 'preparing' })).toBe(true)
    expect(isKitchenActive({ ...pickup, kitchen_status: 'ready' })).toBe(false)
    expect(isKitchenActive({ ...pickup, kitchen_status: null })).toBe(false)
    expect(isKitchenActive({ ...pickup, source: 'web', kitchen_status: 'paid' })).toBe(false)
    expect(isKitchenActive({ ...pickup, delivery_type: 'dine_in', kitchen_status: 'paid' })).toBe(false)
  })

  it('excludes terminal statuses', () => {
    for (const status of ['picked_up', 'delivered', 'cancelled']) {
      expect(isKitchenActive({ status, delivery_type: 'dine_in' })).toBe(false)
    }
  })

  it('exposes a PostgREST filter matching the predicate', () => {
    expect(KITCHEN_QUEUE_OR_FILTER).toContain('status.in.(paid,accepted,preparing,ready)')
    expect(KITCHEN_QUEUE_OR_FILTER).toContain(
      'and(status.eq.pending,delivery_type.eq.dine_in)'
    )
    expect(KITCHEN_QUEUE_OR_FILTER).toContain(
      'and(status.eq.pending,source.eq.counter)'
    )
    expect(KITCHEN_QUEUE_OR_FILTER).toContain(
      'and(status.eq.delivered,source.eq.counter,delivery_type.eq.self_pickup,kitchen_status.in.(paid,preparing))'
    )
  })
})

describe('isKitchenTicketVisible', () => {
  const NOW = new Date('2026-12-12T16:00:00.000Z')
  const cutoff = new Date(
    NOW.getTime() - KITCHEN_AUTO_HIDE_AFTER_MINUTES * 60_000
  )
  const activeAt = (createdAt: string | Date) => ({
    status: 'preparing',
    created_at: createdAt,
  })

  it('auto-hides kitchen tickets after 60 minutes', () => {
    expect(KITCHEN_AUTO_HIDE_AFTER_MINUTES).toBe(60)
  })

  it('keeps an active ticket until it is strictly older than the cutoff', () => {
    expect(isKitchenTicketVisible(activeAt(cutoff), NOW)).toBe(true)
    expect(
      isKitchenTicketVisible(activeAt(new Date(cutoff.getTime() + 1)), NOW)
    ).toBe(true)
    expect(
      isKitchenTicketVisible(activeAt(new Date(cutoff.getTime() - 1)), NOW)
    ).toBe(false)
  })

  it('still applies the kitchen-active status rules', () => {
    expect(
      isKitchenTicketVisible({ status: 'delivered', created_at: cutoff }, NOW)
    ).toBe(false)
    expect(
      isKitchenTicketVisible({ status: 'pending', created_at: cutoff }, NOW)
    ).toBe(false)
  })

  it('keeps a ticket with an unreadable timestamp visible', () => {
    expect(isKitchenTicketVisible({ status: 'preparing' }, NOW)).toBe(true)
    expect(
      isKitchenTicketVisible(
        { status: 'preparing', created_at: 'not-a-date' },
        NOW
      )
    ).toBe(true)
  })
})

describe('generateOrderNumber', () => {
  it('is deterministic for injected time and randomness', () => {
    expect(generateOrderNumber(1_700_000_000_000, () => 0.123456)).toBe(
      generateOrderNumber(1_700_000_000_000, () => 0.123456)
    )
  })

  it('starts with MK and carries a four-character suffix', () => {
    const value = generateOrderNumber(1_700_000_000_000, () => 0.5)
    expect(value).toMatch(/^MK[0-9A-Z]{9,}$/)
    expect(value.length).toBeGreaterThan(6)
  })
})
