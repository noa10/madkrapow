import { sendEmail } from './shipping-emails'
import type { PrintHealth, PrintMetrics } from '@/lib/printing/health'

export type PrintAlertDelivery = 'sent' | 'skipped' | 'failed'

/**
 * Email the shop admin when the print queue needs attention. Delivery is best
 * effort: the dashboard is the primary surface, so a missing Resend key must
 * not make the health cron fail.
 */
export async function sendPrintHealthAlert(
  metrics: PrintMetrics,
  health: PrintHealth
): Promise<PrintAlertDelivery> {
  const to = process.env.ADMIN_EMAIL
  if (!to) {
    console.warn('[Print] ADMIN_EMAIL not configured, skipping health alert')
    return 'skipped'
  }

  if (!process.env.RESEND_API_KEY) {
    console.warn('[Print] RESEND_API_KEY not configured, skipping health alert')
    return 'skipped'
  }

  const alertItems = health.alerts
    .map((alert) => `<li>${alert}</li>`)
    .join('')

  const sent = await sendEmail({
    to,
    subject: '[Admin] Print queue needs attention',
    html: `
      <h2>Print queue alert</h2>
      <ul>${alertItems}</ul>
      <h3>Current state</h3>
      <p>
        Pending: ${metrics.jobs.pending} &middot;
        Printing: ${metrics.jobs.printing} &middot;
        Failed: ${metrics.jobs.failed}
      </p>
      <h3>Last 24 hours</h3>
      <p>
        Claimed: ${metrics.events.claimed} &middot;
        Printed: ${metrics.events.printed} &middot;
        Ack failed: ${metrics.events.ack_failed} &middot;
        Lease expiries: ${metrics.events.lease_expired} &middot;
        Retried: ${metrics.events.retried}
      </p>
      <p>
        Oldest pending: ${Math.floor(metrics.oldest_pending_age_seconds / 60)} minutes &middot;
        Stuck leases: ${metrics.stuck_leases}
      </p>
      <p><a href="https://madkrapow.com/admin/printing">Open the print dashboard</a></p>
    `,
  })

  return sent ? 'sent' : 'failed'
}
