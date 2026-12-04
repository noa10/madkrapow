/**
 * Claim pending print jobs exactly once.
 *
 * Every path that prints an order without being asked — the LAN bridge polling
 * and the merchant app's realtime auto-print — shares this routine so the two
 * can never disagree about what has already printed. A job is claimed by
 * inserting an `order_events` row named `printed_<type>`; the unique index on
 * (order_id, event_type) is what actually makes the claim atomic, so two
 * clients racing each other is harmless: the loser's insert fails and it skips.
 */

import { getServiceClient } from '@/lib/supabase/server'
import { loadPrintOrder } from './order-loader'
import {
  AUTO_COMPLETED_PICKUP_OR_FILTER,
  PRINTED_EVENT_PREFIX,
  buildJobBytes,
  jobTypesForOrder,
  printedMarkerFor,
} from './dispatch'
import { toBase64 } from './escpos'
import { loadPrintStoreSettings } from './store-settings'
import type { PrintJobType } from './jobs'

/** Postgres foreign-key violation: the referenced order no longer exists. */
const PG_FOREIGN_KEY_VIOLATION = '23503'
/** Postgres unique violation: another client claimed the job first. */
const PG_UNIQUE_VIOLATION = '23505'

/**
 * How far back each channel looks for jobs that never printed.
 *
 * The bridge is a long-lived process, so a day of slack is safe and lets a
 * pay-later order settled hours later still print. The merchant app is opened
 * by hand: with a 24-hour window its first launch after this feature shipped
 * would dump a day of old orders onto paper, so it only looks back far enough
 * to cover a restart between an order arriving and the app printing it.
 */
const CLAIM_WINDOW_MS: Record<'bridge' | 'staff', number> = {
  bridge: 24 * 3600_000,
  staff: 30 * 60_000,
}
const ACTIVE_STATUSES = ['paid', 'preparing', 'ready', 'delivering', 'completed']

export interface ClaimedJob {
  job_id: string
  order_id: string
  type: PrintJobType
  /** Base64 ESC/POS bytes, ready to send to a printer. */
  bytes: string
}

/** Keep each `in.(...)` URL short enough for PostgREST. */
const MARKER_BATCH_SIZE = 100

/**
 * Every `printed_*` marker for the candidate orders, keyed `orderId:eventType`.
 *
 * Batched so a poll costs a handful of queries instead of two per order per
 * job type — completed pickups stay in the look-back window long after their
 * docket and receipt have printed.
 */
async function fetchPrintedMarkers(
  supabase: ReturnType<typeof getServiceClient>,
  orderIds: string[]
): Promise<Set<string>> {
  const printed = new Set<string>()
  for (let i = 0; i < orderIds.length; i += MARKER_BATCH_SIZE) {
    const batch = orderIds.slice(i, i + MARKER_BATCH_SIZE)
    const { data, error } = await supabase
      .from('order_events')
      .select('order_id, event_type')
      .in('order_id', batch)
      .like('event_type', `${PRINTED_EVENT_PREFIX}%`)
    if (error) throw new Error(`Failed to load print markers: ${error.message}`)
    for (const marker of (data ?? []) as { order_id: string; event_type: string }[]) {
      printed.add(`${marker.order_id}:${marker.event_type}`)
    }
  }
  return printed
}

/**
 * Print jobs that became due inside the channel's window and have not printed
 * yet. Returns an empty list when auto-printing is switched off in settings.
 *
 * The window uses `updated_at`, not `created_at`, so a pay-later order settled
 * hours later still prints its receipt; the docket marker dedupes it.
 */
export async function claimPendingJobs(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
  const supabase = getServiceClient()
  const settings = await loadPrintStoreSettings(supabase)
  if (!settings.autoPrintEnabled) return []

  const since = new Date(Date.now() - CLAIM_WINDOW_MS[via]).toISOString()
  // POS counter pickups are `delivered` the moment they are paid, so they sit
  // outside ACTIVE_STATUSES. They join the claim only when `kitchen_status` is
  // non-null, which is set on new POS orders and left null on historical
  // delivered rows — those must never be resurrected by a poller.
  const statusFilter = [
    `status.in.(${[...ACTIVE_STATUSES, 'pending'].join(',')})`,
    AUTO_COMPLETED_PICKUP_OR_FILTER,
  ].join(',')
  const { data: orders, error } = await supabase
    .from('orders')
    .select('id, source, status, delivery_type, kitchen_status')
    .or(statusFilter)
    .gte('updated_at', since)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`Failed to load orders: ${error.message}`)

  const candidates = orders ?? []
  const jobs: ClaimedJob[] = []

  // A completed pickup keeps matching until it leaves the window, so on a busy
  // day the candidate list holds hundreds of already-printed orders. Resolve
  // every print marker in a few batched queries instead of re-checking each
  // order and job type one round-trip at a time on every poll.
  const printed = await fetchPrintedMarkers(
    supabase,
    candidates.map((row) => row.id as string)
  )

  for (const row of candidates) {
    const types = jobTypesForOrder({
      source: row.source as string,
      status: row.status as string,
      delivery_type: row.delivery_type as string | null,
      kitchen_status: row.kitchen_status as string | null,
    })
    // A pending web checkout is an abandoned cart: no jobs, nothing to print.
    if (types.length === 0) continue

    const pendingTypes = types.filter(
      (type) => !printed.has(`${row.id}:${printedMarkerFor(type)}`)
    )
    if (pendingTypes.length === 0) continue

    // The order may have been deleted/voided since the query above. Confirm it
    // still exists before doing the (more expensive) render work; the marker
    // insert below re-checks, since a delete can land in between.
    const { data: liveOrder } = await supabase
      .from('orders')
      .select('id')
      .eq('id', row.id)
      .maybeSingle()
    if (!liveOrder) continue

    for (const type of pendingTypes) {
      const marker = printedMarkerFor(type)

      // The order may have been deleted/voided since the query above.
      const order = await loadPrintOrder(supabase, row.id)
      if (!order) continue

      const bytes = buildJobBytes(order, type, { store: settings })
      const { error: markerError } = await supabase.from('order_events').insert({
        order_id: row.id,
        event_type: marker,
        new_value: { via },
      })
      if (markerError) {
        const code = (markerError as { code?: string }).code
        // The order was deleted (or voided and purged) between the query above
        // and this claim — routine churn, not a failure worth alerting on.
        if (code === PG_FOREIGN_KEY_VIOLATION) continue
        // Another client won the race; its marker already guards the job.
        if (code === PG_UNIQUE_VIOLATION) continue
        console.error('[Print] failed to claim job:', markerError.message)
        continue
      }
      jobs.push({ job_id: `${row.id}:${type}`, order_id: row.id, type, bytes: toBase64(bytes) })
    }
  }

  return jobs
}
