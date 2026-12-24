/**
 * Lease pending print jobs to one queue consumer.
 *
 * Every path that prints an order without being asked — the LAN bridge polling
 * and the merchant app's realtime auto-print — shares this routine so they share one authoritative
 * job status without assuming it proves physical output.
 *
 * The durable `print_jobs` queue leases each row to one channel and only marks
 * it printed after an explicit ack. PRINT_JOBS_V2 doubles as a pause switch:
 * while it is off this routine claims nothing, which stops auto-printing
 * without touching the queue — manual printing keeps working.
 */

import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'
import { ackPrintJob } from './ack'
import { loadPrintOrder } from './order-loader'
import { buildJobBytes } from './dispatch'
import { toBase64 } from './escpos'
import { loadPrintStoreSettingsCached } from './store-settings'
import type { PrintJobType } from './jobs'

/**
 * How many jobs one claim may lease, per channel.
 *
 * The 60-second lease must cover every print plus its ack round-trip. The
 * bridge prints at the 8s printer timeout and acks within 5s (3 × 13s = 39s),
 * while the staff app leases a single job: claiming two would spend an attempt
 * on the second job even when the first one fails before anything is printed.
 */
export const CLAIM_BATCH_LIMITS: Record<'bridge' | 'staff', number> = {
  bridge: 3,
  staff: 1,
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

/**
 * Print jobs that became due and have not printed yet. Returns an empty list
 * when auto-printing is switched off in settings, or while PRINT_JOBS_V2 is
 * off (pause switch).
 */
export async function claimPendingJobs(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
  if (!env.PRINT_JOBS_V2) return []
  return claimFromQueue(via)
}

interface PrintJobRow {
  id: string
  order_id: string
  job_type: PrintJobType
  claim_token: string | null
}

/**
 * Lease from the durable queue, then render each leased row. Rendering happens
 * after the lease is taken so a slow render cannot let two clients print the
 * same job. A render failure acks the job as failed — that either schedules a
 * retry or parks it — and is omitted from the response.
 */
async function claimFromQueue(via: 'bridge' | 'staff'): Promise<ClaimedJob[]> {
  const supabase = getServiceClient()
  const settings = await loadPrintStoreSettingsCached(supabase)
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
        // An expired unacknowledged lease is parked for staff review.
        console.error(
          `[Print] failed to release unrenderable job ${row.id}:`,
          ackError instanceof Error ? ackError.message : ackError
        )
      }
    }
  }
  return jobs
}
