import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'
import {
  evaluatePrintHealth,
  PRINT_ALERT_COOLDOWN_MS,
  PRINT_ALERT_RESERVATION_MS,
  type PrintMetrics,
} from '@/lib/printing/health'
import { sendPrintHealthAlert } from '@/lib/notifications/print-alerts'

export const dynamic = 'force-dynamic'

type ServiceClient = ReturnType<typeof getServiceClient>

/**
 * Atomically claim the right to send an alert email. Returns false when the
 * cooldown has not elapsed or another run currently holds the reservation.
 */
async function reserveAlert(supabase: ServiceClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('reserve_print_alert', {
    p_cooldown_seconds: Math.round(PRINT_ALERT_COOLDOWN_MS / 1000),
    p_reservation_seconds: Math.round(PRINT_ALERT_RESERVATION_MS / 1000),
  })
  if (error) throw new Error(error.message)
  return data === true
}

/** The email was delivered: start the cooldown and drop the reservation. */
async function finalizeAlert(supabase: ServiceClient, alerts: string[]) {
  const { error } = await supabase.rpc('finalize_print_alert', { p_alerts: alerts })
  if (error) console.warn('[Print] could not record alert cooldown state:', error.message)
}

/** The email was not delivered: free the slot so the next run can retry. */
async function releaseAlert(supabase: ServiceClient) {
  const { error } = await supabase.rpc('release_print_alert')
  if (error) console.warn('[Print] could not release alert reservation:', error.message)
}

async function clearAlertState(supabase: ServiceClient) {
  const { error } = await supabase.rpc('clear_print_alert')
  if (error) console.warn('[Print] could not clear alert cooldown state:', error.message)
}

/**
 * Print queue health check for an external scheduler.
 *
 * GET and POST both work so this can be wired to Vercel Cron, GitHub Actions
 * or a plain curl. The response always includes the metrics; an alert email is
 * sent only when a threshold is crossed and ADMIN_EMAIL/RESEND_API_KEY are set.
 */
async function handle(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  }

  if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!env.PRINT_JOBS_V2) {
    return NextResponse.json({ ok: true, enabled: false, skipped: 'print-queue-disabled' })
  }

  try {
    const supabase = getServiceClient()
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { data, error } = await supabase.rpc('get_print_job_metrics', { p_since: since })
    if (error) throw new Error(error.message)

    const metrics = data as PrintMetrics
    const health = evaluatePrintHealth(metrics)
    let email: 'sent' | 'skipped' | 'failed' = 'skipped'
    let suppressed = false

    if (health.healthy) {
      // The incident is over: the next one should alert immediately.
      await clearAlertState(supabase)
    } else if (!(await reserveAlert(supabase))) {
      // Inside the cooldown window, or another run is sending right now.
      suppressed = true
    } else {
      let delivered = false
      try {
        email = await sendPrintHealthAlert(metrics, health)
        // Only a delivered email starts the cooldown.
        if (email === 'sent') {
          await finalizeAlert(supabase, health.alerts)
          delivered = true
        }
      } finally {
        // A failed or thrown send frees the slot so the next run retries.
        if (!delivered) await releaseAlert(supabase)
      }
    }

    return NextResponse.json({ ok: true, enabled: true, ...health, email, suppressed, metrics })
  } catch (err) {
    console.error('[Print] health check failed:', err)
    return NextResponse.json({ error: 'Print health check failed' }, { status: 500 })
  }
}

export async function GET(req: NextRequest) {
  return handle(req)
}

export async function POST(req: NextRequest) {
  return handle(req)
}
