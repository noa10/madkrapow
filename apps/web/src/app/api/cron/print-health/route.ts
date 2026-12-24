import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'
import { evaluatePrintHealth, PRINT_ALERT_COOLDOWN_MS, type PrintMetrics } from '@/lib/printing/health'
import { sendPrintHealthAlert } from '@/lib/notifications/print-alerts'

export const dynamic = 'force-dynamic'

const ALERT_STATE_ID = 'health'

type ServiceClient = ReturnType<typeof getServiceClient>

/** Last time an alert email actually went out, or null when none is recorded. */
async function lastAlertSentAt(supabase: ServiceClient): Promise<string | null> {
  const { data, error } = await supabase
    .from('print_alert_state')
    .select('last_sent_at')
    .eq('id', ALERT_STATE_ID)
    .maybeSingle()
  if (error) {
    console.warn('[Print] could not read alert cooldown state:', error.message)
    return null
  }
  return (data as { last_sent_at?: string } | null)?.last_sent_at ?? null
}

async function clearAlertState(supabase: ServiceClient) {
  const { error } = await supabase.from('print_alert_state').delete().eq('id', ALERT_STATE_ID)
  if (error) console.warn('[Print] could not clear alert cooldown state:', error.message)
}

async function recordAlertSent(supabase: ServiceClient, sentAt: string, alerts: string[]) {
  const { error } = await supabase
    .from('print_alert_state')
    .upsert({ id: ALERT_STATE_ID, last_sent_at: sentAt, last_alerts: alerts, updated_at: sentAt })
  if (error) console.warn('[Print] could not record alert cooldown state:', error.message)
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
    } else {
      const lastSentAt = await lastAlertSentAt(supabase)
      const lastSentMs = lastSentAt ? Date.parse(lastSentAt) : NaN
      if (Number.isFinite(lastSentMs) && Date.now() - lastSentMs < PRINT_ALERT_COOLDOWN_MS) {
        suppressed = true
      } else {
        email = await sendPrintHealthAlert(metrics, health)
        // Only a delivered email starts the cooldown; a failed send retries on the next run.
        if (email === 'sent') {
          await recordAlertSent(supabase, new Date().toISOString(), health.alerts)
        }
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
