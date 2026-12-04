/**
 * Claim pending print jobs exactly once.
 *
 * Every path that prints an order without being asked — the LAN bridge polling
 * and the merchant app's realtime auto-print — shares this routine so the two
 * can never disagree about what has already printed.
 *
 * With PRINT_JOBS_V2 the durable `print_jobs` queue leases each row to one
 * channel and only marks it printed after an explicit ack. The legacy path
 * claims by inserting an `order_events` row named `printed_<type>`; its unique
 * index on (order_id, event_type) makes that claim atomic.
 */

import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'
import { ackPrintJob } from './ack'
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

/**
 * How many jobs one claim may lease, per channel.
 *
 * The 60-second lease must cover every print plus its ack round-trip. The
 * bridge prints at the 8s printer timeout and acks within 5s (3 × 13s = 39s),
 * while the staff app prints at 15s and its ack can take 10s — or 20s across a
 * token refresh — so it leases two (2 × 25s = 50s worst case).
 */
export const CLAIM_BATCH_LIMITS: Record<'bridge' | 'staff', number> = {
  bridge: 3,
  staff: 2,
}

export interface ClaimedJob {
  job_id: string
  order_id: string
  type: PrintJobType
  /** Base64 ESC/POS bytes, ready to send to a printer. */
  bytes: string
  /**
   * Lease token minted by claim_print_jobs. Required to ack the job; a reclaim
   * rotates it, so a late ack from a previous lease is a no-op.
   */
  claim_token: string | null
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
 * Print jobs that became due and have not printed yet. Returns an empty list
 * when auto-printing is switched off in settings.
 *
 * PRINT_JOBS_V2 selects the durable queue; the legacy scan below stays in place
 * until every printer acknowledges jobs so a rollback is a flag flip.
 */
export async function claimPendingJobs(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
  if (env.PRINT_JOBS_V2) return claimPendingJobsV2(via)
  return claimPendingJobsLegacy(via)
}

interface PrintJobRow {
  id: string
  order_id: string
  job_type: PrintJobType
  claim_token: string | null
}

/**
 * Claim from the durable queue, then render each leased row. Rendering happens
 * after the lease is taken so a slow render cannot let two clients print the
 * same job. A render failure acks the job as failed — that either schedules a
 * retry or parks it — and is omitted from the response.
 */
async function claimPendingJobsV2(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
  const supabase = getServiceClient()
  const settings = await loadPrintStoreSettings(supabase)
  if (!settings.autoPrintEnabled) return []

  const { data, error } = await supabase.rpc('claim_print_jobs', {
    p_channel: via,
    p_limit: CLAIM_BATCH_LIMITS[via],
  })
  if (error) throw new Error(`Failed to claim print jobs: ${error.message}`)

  const jobs: ClaimedJob[] = []
  for (const row of (data ?? []) as PrintJobRow[]) {
    try {
      const order = await loadPrintOrder(supabase, row.order_id)
      if (!order) throw new Error('Order not found while rendering print job')
      const bytes = buildJobBytes(order, row.job_type, { store: settings })
      jobs.push({
        job_id: row.id,
        order_id: row.order_id,
        type: row.job_type,
        bytes: toBase64(bytes),
        claim_token: row.claim_token,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to render print job'
      console.error(`[Print] failed to render claimed job ${row.id}:`, message)
      try {
        await ackPrintJob(row.id, false, message, row.claim_token)
      } catch (ackError) {
        // The lease expires in 60 seconds and the job becomes claimable again.
        console.error(
          `[Print] failed to release unrenderable job ${row.id}:`,
          ackError instanceof Error ? ackError.message : ackError
        )
      }
    }
  }
  return jobs
}

/**
 * Legacy claim path: scan recently updated active orders and insert a
 * `printed_<type>` marker per job. The unique index on (order_id, event_type)
 * makes the insert atomic, so two clients racing each other is harmless.
 *
 * The window uses `updated_at`, not `created_at`, so a pay-later order settled
 * hours later still prints its receipt; the docket marker dedupes it.
 */
async function claimPendingJobsLegacy(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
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
      jobs.push({
        job_id: `${row.id}:${type}`,
        order_id: row.id,
        type,
        bytes: toBase64(bytes),
        claim_token: null,
      })
    }
  }

  return jobs
}
