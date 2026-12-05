/**
 * Pure UI helpers for admin order status transitions.
 *
 * Mirrors the forward-action mapping previously inlined in the now-removed
 * `CompactOrderActions` row-action component. Kept dependency-free
 * (no React, no side effects) so it can be unit tested in the node
 * environment and reused by the extracted `useOrderStatusTransition` hook.
 */

import { differenceInMinutes, parseISO } from 'date-fns';

import {
  CANCELLABLE_STATUSES,
  TERMINAL_STATUSES,
  isAutoCompletedCounterPickup,
  isStaffCompletedPickup,
  parseOrderStatus,
} from './status';

export interface PrimaryAction {
  label: string;
  shortLabel: string;
  nextStatus: string;
}

/** Order facts needed to resolve actions that depend on fulfilment. */
export interface OrderTransitionContext {
  source?: string | null;
  deliveryType?: string | null;
}

/** Forward-action mapping shown on the admin order actions control. */
const PRIMARY_ACTIONS: Readonly<Record<string, PrimaryAction>> = {
  pending: { label: 'Take Payment', shortLabel: 'Pay', nextStatus: 'paid' },
  paid: { label: 'Start Preparing', shortLabel: 'Prepare', nextStatus: 'preparing' },
  preparing: { label: 'Mark Ready', shortLabel: 'Ready', nextStatus: 'ready' },
};

/**
 * Staff finish a store-fulfilled self-pickup themselves. Counter take-aways
 * complete when marked ready; every pickup already stranded in `ready` needs
 * this explicit action once the customer has collected.
 */
const COMPLETE_PICKUP: PrimaryAction = {
  label: 'Complete Order',
  shortLabel: 'Complete',
  nextStatus: 'delivered',
};

/**
 * Resolve the primary forward action for a status, or `null` when the
 * status has no admin forward action (terminal and non-flow statuses).
 * Pass the order context so a ready self-pickup can be completed.
 */
export function getPrimaryAction(
  status: string,
  context?: OrderTransitionContext
): PrimaryAction | null {
  if (
    status === 'ready' &&
    context &&
    isStaffCompletedPickup(context.source, context.deliveryType)
  ) {
    return COMPLETE_PICKUP;
  }
  return PRIMARY_ACTIONS[status] ?? null;
}

export interface CancelAvailability {
  canCancel: boolean;
  isTerminal: boolean;
}

/** Order facts needed to resolve cancellation for an auto-completed pickup. */
export interface CancelContext {
  source?: string | null;
  deliveryType?: string | null;
  kitchenStatus?: string | null;
}

/**
 * Whether the admin can cancel from this status, and whether the status is
 * terminal. Unknown wire values are treated as neither cancellable nor
 * terminal (mirrors `CompactOrderActions`).
 *
 * A counter take-away the POS completed at payment is `delivered` but still
 * needs a correction path: a mis-keyed ticket has to be voidable. It is
 * therefore cancellable (by an admin or manager — the status route enforces
 * that) and not treated as terminal for the UI.
 */
export function getCancelAvailability(
  status: string,
  context?: CancelContext
): CancelAvailability {
  const parsed = parseOrderStatus(status);
  const cancellableAutoPickup =
    parsed === 'delivered' &&
    context != null &&
    isAutoCompletedCounterPickup(
      parsed,
      context.source,
      context.deliveryType,
      context.kitchenStatus
    );
  return {
    canCancel:
      parsed !== 'unknown' &&
      (CANCELLABLE_STATUSES.has(parsed) || cancellableAutoPickup),
    isTerminal:
      parsed !== 'unknown' && TERMINAL_STATUSES.has(parsed) && !cancellableAutoPickup,
  };
}

/** Orders younger than this should confirm before being marked ready. */
export const READY_WARNING_MINUTES = 5;

/**
 * Whether marking an order ready is early enough to warrant a confirmation
 * first — the caller should warn rather than transition immediately.
 *
 * Extracted verbatim from the inline gate in `useOrderStatusTransition` so the
 * boundary is unit-testable without React. Note the deliberate edge behaviour
 * inherited from `differenceInMinutes` truncation: exactly
 * `READY_WARNING_MINUTES` old is **not** early (5 < 5 is false), and a
 * future-dated `createdAt` (clock skew) counts as early.
 */
export function isReadyTooEarly(createdAt: string, now: Date): boolean {
  return differenceInMinutes(now, parseISO(createdAt)) < READY_WARNING_MINUTES;
}
