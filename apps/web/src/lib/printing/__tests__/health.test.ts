import { describe, expect, it } from 'vitest'
import { evaluatePrintHealth, PRINT_HEALTH_THRESHOLDS, type PrintMetrics } from '../health'

function metrics(overrides: Partial<PrintMetrics> = {}): PrintMetrics {
  return {
    since: '2026-12-05T00:00:00.000Z',
    generated_at: '2026-12-06T00:00:00.000Z',
    jobs: { pending: 0, printing: 0, printed: 12, failed: 0 },
    events: { claimed: 12, printed: 12, ack_failed: 0, lease_expired: 0, retried: 0 },
    oldest_pending_age_seconds: 0,
    stuck_leases: 0,
    ...overrides,
  }
}

describe('evaluatePrintHealth', () => {
  it('treats a clean queue as healthy', () => {
    expect(evaluatePrintHealth(metrics())).toEqual({ healthy: true, alerts: [] })
  })

  it('alerts when a job is parked as failed', () => {
    const health = evaluatePrintHealth(metrics({ jobs: { ...metrics().jobs, failed: 2 } }))
    expect(health.healthy).toBe(false)
    expect(health.alerts).toContain('2 print jobs are parked as failed')
  })

  it('alerts when a lease expires without an ack', () => {
    const health = evaluatePrintHealth(metrics({ stuck_leases: 1 }))
    expect(health.alerts).toContain('1 print lease has expired without an ack')
  })

  it('alerts when the oldest pending job passes fifteen minutes', () => {
    const health = evaluatePrintHealth(
      metrics({ oldest_pending_age_seconds: PRINT_HEALTH_THRESHOLDS.oldestPendingSeconds + 1 })
    )
    expect(health.alerts).toContain('The oldest pending print job is 15 minutes old')
  })

  it('does not alert at exactly fifteen minutes', () => {
    const health = evaluatePrintHealth(
      metrics({ oldest_pending_age_seconds: PRINT_HEALTH_THRESHOLDS.oldestPendingSeconds })
    )
    expect(health.healthy).toBe(true)
  })

  it('alerts after five failed acknowledgements', () => {
    const health = evaluatePrintHealth(
      metrics({ events: { ...metrics().events, ack_failed: 5 } })
    )
    expect(health.alerts).toContain('5 print acknowledgements failed in the last 24 hours')
  })

  it('does not alert at four failed acknowledgements', () => {
    const health = evaluatePrintHealth(
      metrics({ events: { ...metrics().events, ack_failed: 4 } })
    )
    expect(health.healthy).toBe(true)
  })

  it('alerts after three lease expiries in the window', () => {
    const health = evaluatePrintHealth(
      metrics({ events: { ...metrics().events, lease_expired: 3 } })
    )
    expect(health.alerts).toContain('3 print leases expired in the last 24 hours')
  })
})
