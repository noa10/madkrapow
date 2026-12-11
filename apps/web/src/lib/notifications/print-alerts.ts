import { env } from '@/lib/validators/env'
import { sendEmail } from './shipping-emails'
import { renderBrandedEmail } from './email-layout'
import type { PrintHealth, PrintMetrics } from '@/lib/printing/health'

export type PrintAlertDelivery = 'sent' | 'skipped' | 'failed'

/**
 * Email the shop admin when the print queue needs attention. Delivery is best
 * effort: the dashboard is the primary surface, so a missing Resend key must
 * not make the health cron fail.
 */
export async function sendPrintHealthAlert(
  metrics: PrintMetrics,
  health: PrintHealth,
): Promise<PrintAlertDelivery> {
  const to = env.ADMIN_EMAIL || process.env.ADMIN_EMAIL
  if (!to) {
    console.warn('[Print] ADMIN_EMAIL not configured, skipping health alert')
    return 'skipped'
  }

  if (!env.RESEND_API_KEY) {
    console.warn('[Print] RESEND_API_KEY not configured, skipping health alert')
    return 'skipped'
  }

  const { html, text } = renderBrandedEmail({
    preheader: health.alerts[0] ?? 'The print queue needs attention.',
    eyebrow: 'Print queue',
    heading: 'Print queue needs attention',
    intro: `The kitchen printer has raised ${health.alerts.length} alert${health.alerts.length === 1 ? '' : 's'} in the last check.`,
    details: [
      { label: 'Pending jobs', value: String(metrics.jobs.pending) },
      { label: 'Printing', value: String(metrics.jobs.printing) },
      { label: 'Failed', value: String(metrics.jobs.failed) },
      { label: 'Oldest pending', value: `${Math.floor(metrics.oldest_pending_age_seconds / 60)} minutes` },
      { label: 'Stuck leases', value: String(metrics.stuck_leases) },
      { label: 'Last 24h claimed', value: String(metrics.events.claimed) },
      { label: 'Last 24h printed', value: String(metrics.events.printed) },
      { label: 'Ack failed', value: String(metrics.events.ack_failed) },
      { label: 'Lease expiries', value: String(metrics.events.lease_expired) },
      { label: 'Retried', value: String(metrics.events.retried) },
    ],
    paragraphs: health.alerts.map(alert => `• ${alert}`),
    cta: { label: 'Open the print dashboard', url: 'https://madkrapow.com/admin/printing' },
    tone: 'amber',
  })

  const sent = await sendEmail({
    to,
    subject: '[Admin] Print queue needs attention',
    html,
    text,
  })

  return sent ? 'sent' : 'failed'
}
