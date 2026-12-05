import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'
import { evaluatePrintHealth, type PrintMetrics } from '@/lib/printing/health'
import { sendPrintHealthAlert } from '@/lib/notifications/print-alerts'

export const dynamic = 'force-dynamic'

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
    const email = health.healthy ? 'skipped' : await sendPrintHealthAlert(metrics, health)

    return NextResponse.json({ ok: true, enabled: true, ...health, email, metrics })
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
