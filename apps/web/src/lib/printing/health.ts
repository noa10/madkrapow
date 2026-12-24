/**
 * Print queue health rules shared by the admin dashboard and the health cron.
 *
 * The queue is healthy when nothing is parked, no lease has expired, the oldest
 * pending job is still fresh, and failures are not repeating. The thresholds
 * are deliberately generous: a single retry after a paper jam is normal, five
 * failed acks or a fifteen-minute-old pending job is not.
 */

export interface PrintMetrics {
  since: string
  generated_at: string
  jobs: {
    pending: number
    printing: number
    printed: number
    failed: number
  }
  events: {
    claimed: number
    printed: number
    ack_failed: number
    lease_expired: number
    retried: number
    expired?: number
  }
  oldest_pending_age_seconds: number
  stuck_leases: number
}

export interface PrintHealth {
  healthy: boolean
  alerts: string[]
}

export const PRINT_HEALTH_THRESHOLDS = {
  ackFailures: 5,
  leaseExpiries: 3,
  oldestPendingSeconds: 15 * 60,
} as const

/** An ongoing incident emails at most once per window instead of every run. */
export const PRINT_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000

/**
 * How long a run owns the alert slot while sending. Short enough that a run
 * that dies mid-send cannot silence alerts for long; long enough to cover the
 * Resend request. Finalize or release clears it immediately.
 */
export const PRINT_ALERT_RESERVATION_MS = 5 * 60 * 1000

export function evaluatePrintHealth(metrics: PrintMetrics): PrintHealth {
  const alerts: string[] = []

  if (metrics.jobs.failed > 0) {
    alerts.push(
      `${metrics.jobs.failed} print job${metrics.jobs.failed === 1 ? ' is' : 's are'} parked as failed`
    )
  }

  if (metrics.stuck_leases > 0) {
    alerts.push(
      `${metrics.stuck_leases} print lease${metrics.stuck_leases === 1 ? ' has' : 's have'} expired without an ack`
    )
  }

  if (metrics.oldest_pending_age_seconds > PRINT_HEALTH_THRESHOLDS.oldestPendingSeconds) {
    const minutes = Math.floor(metrics.oldest_pending_age_seconds / 60)
    alerts.push(`The oldest pending print job is ${minutes} minutes old`)
  }

  if (metrics.events.ack_failed >= PRINT_HEALTH_THRESHOLDS.ackFailures) {
    alerts.push(
      `${metrics.events.ack_failed} print acknowledgements failed in the last 24 hours`
    )
  }

  if (metrics.events.lease_expired >= PRINT_HEALTH_THRESHOLDS.leaseExpiries) {
    alerts.push(
      `${metrics.events.lease_expired} print leases expired in the last 24 hours`
    )
  }

  return { healthy: alerts.length === 0, alerts }
}
