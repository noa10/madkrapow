/**
 * Which orders belong on the kitchen board.
 *
 * Table-QR dine-in orders can be created `pending` (the diner chose to pay at
 * the counter) and are cooked immediately. POS Pay-later is no longer created
 * — a counter sale is always paid — but pending counter tickets from before
 * that change stay active until they are settled. Pending web delivery/pickup
 * orders are abandoned checkouts and must stay off the board.
 *
 * A counter take-away is marked `delivered` as soon as its payment succeeds,
 * because the customer collects it at the counter. It still has to be cooked,
 * so it stays on the board while `kitchen_status` is `paid` or `preparing`;
 * `ready` removes it. Every other delivered order is finished.
 *
 * Shared by the kitchen page, its data hook and the tests so the fetch filter
 * and the client filter cannot drift.
 */

import { isCounterPickup } from './status'

export const KITCHEN_ACTIVE_STATUSES = [
  'paid',
  'accepted',
  'preparing',
  'ready',
] as const

/** Kitchen progress of a counter take-away that completed at payment. */
export const KITCHEN_COUNTER_PICKUP_STATUSES = ['paid', 'preparing'] as const

export function isKitchenActive(order: {
  status: string
  delivery_type?: string | null
  source?: string | null
  kitchen_status?: string | null
}): boolean {
  if (order.status === 'delivered') {
    // Counter take-away is marked delivered the moment it is paid, but the
    // food still has to be cooked. It stays on the board until the kitchen
    // marks it ready; every other delivered order is finished.
    return (
      isCounterPickup(order.source, order.delivery_type) &&
      (KITCHEN_COUNTER_PICKUP_STATUSES as readonly string[]).includes(
        order.kitchen_status ?? ''
      )
    )
  }
  if ((KITCHEN_ACTIVE_STATUSES as readonly string[]).includes(order.status)) {
    return true
  }
  if (order.status !== 'pending') return false
  return order.delivery_type === 'dine_in' || order.source === 'counter'
}

/**
 * Tickets older than this leave the board even when their status never moved.
 * They are hidden only — the order row and its status are left untouched so
 * reports and the order history still see the real state.
 */
export const KITCHEN_AUTO_HIDE_AFTER_MINUTES = 60
const KITCHEN_AUTO_HIDE_AFTER_MS = KITCHEN_AUTO_HIDE_AFTER_MINUTES * 60_000

function toEpochMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

/**
 * Whether the ticket still belongs on the board at `now`.
 *
 * Visibility is the kitchen-active status rule plus a 60-minute age cap. The
 * cap is strict: a ticket exactly 60 minutes old is still visible and it
 * disappears on the next tick. A missing or unreadable `created_at` keeps the
 * ticket visible rather than silently hiding food that needs cooking.
 */
export function isKitchenTicketVisible(
  order: {
    status: string
    delivery_type?: string | null
    source?: string | null
    kitchen_status?: string | null
    created_at?: Date | string | null
  },
  now: Date | number
): boolean {
  if (!isKitchenActive(order)) return false
  const createdMs = toEpochMs(order.created_at)
  if (createdMs == null) return true
  const nowMs = now instanceof Date ? now.getTime() : now
  return nowMs - createdMs <= KITCHEN_AUTO_HIDE_AFTER_MS
}

/**
 * PostgREST `or=` expression matching {@link isKitchenActive}, so the initial
 * fetch cannot be crowded out by completed orders or abandoned checkouts.
 */
export const KITCHEN_QUEUE_OR_FILTER = [
  `status.in.(${KITCHEN_ACTIVE_STATUSES.join(',')})`,
  'and(status.eq.pending,delivery_type.eq.dine_in)',
  'and(status.eq.pending,source.eq.counter)',
  // Built from the same constants as `isKitchenActive` so the fetch filter
  // cannot drift from the in-memory predicate.
  `and(status.eq.delivered,source.eq.counter,delivery_type.eq.self_pickup,kitchen_status.in.(${KITCHEN_COUNTER_PICKUP_STATUSES.join(',')}))`,
].join(',')
