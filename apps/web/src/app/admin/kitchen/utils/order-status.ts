/**
 * Kitchen status presentation.
 *
 * Kept out of the page so the invariant that matters can be tested: every
 * status the kitchen actually fetches must have its own label. `accepted` was
 * missing here once, so accepted orders silently rendered as "Pending" with
 * the pending colour — a wrong status on the ticket the kitchen cooks from.
 */

import { KITCHEN_ACTIVE_STATUSES } from '@/lib/orders/kitchen'

export interface StatusConfig {
  color: string
  label: string
}

/** Order statuses the kitchen is actively working on. */
export const ACTIVE_STATUSES: readonly string[] = KITCHEN_ACTIVE_STATUSES

export { isKitchenActive } from '@/lib/orders/kitchen'

export const STATUS_CONFIG: Record<string, StatusConfig> = {
  pending: {
    color: 'bg-amber-100 text-amber-950 dark:border dark:border-amber-500/50 dark:bg-amber-500/20 dark:text-amber-500',
    label: 'Pending',
  },
  paid: { color: 'bg-sky-100 text-sky-950 dark:bg-sky-500 dark:text-white', label: 'Paid' },
  accepted: { color: 'bg-violet-100 text-violet-950 dark:bg-violet-500 dark:text-white', label: 'Accepted' },
  preparing: { color: 'bg-orange-100 text-orange-950 dark:bg-orange-500 dark:text-white', label: 'Preparing' },
  ready: { color: 'bg-emerald-100 text-emerald-950 dark:bg-emerald-500 dark:text-white', label: 'Ready' },
  delivering: { color: 'bg-indigo-100 text-indigo-950 dark:bg-indigo-500 dark:text-white', label: 'Delivering' },
  completed: { color: 'bg-teal-100 text-teal-950 dark:bg-teal-500 dark:text-white', label: 'Completed' },
  cancelled: {
    color: 'bg-destructive text-destructive-foreground',
    label: 'Cancelled',
  },
}

/** Config for `status`, falling back to pending for anything unrecognised. */
export function statusConfigFor(status: string): StatusConfig {
  return STATUS_CONFIG[status] ?? STATUS_CONFIG.pending
}
