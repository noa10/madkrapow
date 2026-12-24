import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getServiceClient, sendPrintHealthAlert, envState } = vi.hoisted(() => ({
  getServiceClient: vi.fn(),
  sendPrintHealthAlert: vi.fn(),
  envState: { PRINT_JOBS_V2: true },
}))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient }))
vi.mock('@/lib/notifications/print-alerts', () => ({ sendPrintHealthAlert }))
vi.mock('@/lib/validators/env', () => ({ env: envState }))

import { GET, POST } from '../route'

const request = (secret = 'cron-secret') =>
  new Request('http://localhost/api/cron/print-health', {
    headers: { authorization: `Bearer ${secret}` },
  }) as never

const healthyMetrics = {
  since: '2026-12-05T00:00:00.000Z',
  generated_at: '2026-12-06T00:00:00.000Z',
  jobs: { pending: 0, printing: 0, printed: 12, failed: 0 },
  events: { claimed: 12, printed: 12, ack_failed: 0, lease_expired: 0, retried: 0, expired: 0 },
  oldest_pending_age_seconds: 0,
  stuck_leases: 0,
}

const failingMetrics = {
  ...healthyMetrics,
  jobs: { ...healthyMetrics.jobs, failed: 2 },
}

interface AlertRow {
  last_sent_at: string | null
  reserved_until: string | null
}

/**
 * In-memory twin of the print_alert_state row and its RPCs, so tests exercise
 * the same conditional reservation logic the SQL functions implement.
 */
function setup(
  rpcData: unknown = healthyMetrics,
  rpcError: { message: string } | null = null,
  alertState: { last_sent_at: string } | null = null,
  options: { reserveError?: { message: string } | null } = {}
) {
  let row: AlertRow | null = alertState
    ? { last_sent_at: alertState.last_sent_at, reserved_until: null }
    : null
  const now = () => Date.now()

  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    switch (fn) {
      case 'get_print_job_metrics':
        return { data: rpcData, error: rpcError }
      case 'reserve_print_alert': {
        if (options.reserveError) return { data: null, error: options.reserveError }
        const cooldownMs = Number(args?.p_cooldown_seconds ?? 0) * 1000
        const reservationMs = Number(args?.p_reservation_seconds ?? 0) * 1000
        const liveReservation =
          row?.reserved_until != null && Date.parse(row.reserved_until) > now()
        const inCooldown =
          row?.last_sent_at != null && now() - Date.parse(row.last_sent_at) < cooldownMs
        if (liveReservation || inCooldown) return { data: false, error: null }
        row = {
          last_sent_at: row?.last_sent_at ?? null,
          reserved_until: new Date(now() + reservationMs).toISOString(),
        }
        return { data: true, error: null }
      }
      case 'finalize_print_alert':
        if (row) row = { last_sent_at: new Date(now()).toISOString(), reserved_until: null }
        return { data: null, error: null }
      case 'release_print_alert':
        if (row) row = { last_sent_at: row.last_sent_at, reserved_until: null }
        return { data: null, error: null }
      case 'clear_print_alert':
        if (row && (!row.reserved_until || Date.parse(row.reserved_until) <= now())) row = null
        return { data: null, error: null }
      default:
        throw new Error(`unexpected rpc ${fn}`)
    }
  })

  getServiceClient.mockReturnValue({ rpc })
  return { rpc, state: () => row }
}

describe('/api/cron/print-health', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.CRON_SECRET = 'cron-secret'
    envState.PRINT_JOBS_V2 = true
  })

  it('rejects a request without the cron secret', async () => {
    setup()

    const response = await GET(request('wrong'))

    expect(response.status).toBe(401)
    expect(getServiceClient).not.toHaveBeenCalled()
  })

  it('refuses to run when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    setup()

    const response = await GET(request())

    expect(response.status).toBe(503)
  })

  it('skips while PRINT_JOBS_V2 is off', async () => {
    envState.PRINT_JOBS_V2 = false
    setup()

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      enabled: false,
      skipped: 'print-queue-disabled',
    })
    expect(getServiceClient).not.toHaveBeenCalled()
  })

  it('reports healthy without sending an email and clears any cooldown', async () => {
    const { rpc, state } = setup(healthyMetrics, null, {
      last_sent_at: new Date().toISOString(),
    })

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      healthy: true,
      email: 'skipped',
      suppressed: false,
    })
    expect(sendPrintHealthAlert).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('clear_print_alert')
    expect(rpc).toHaveBeenCalledWith('get_print_job_metrics', { p_since: expect.any(String) })
    expect(state()).toBeNull()
  })

  it('sends an alert when a job is parked as failed and records the send', async () => {
    const { rpc, state } = setup(failingMetrics)
    sendPrintHealthAlert.mockResolvedValue('sent')

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      healthy: false,
      email: 'sent',
      suppressed: false,
      alerts: ['2 print jobs are parked as failed'],
    })
    expect(sendPrintHealthAlert).toHaveBeenCalledWith(
      failingMetrics,
      expect.objectContaining({ healthy: false })
    )
    expect(rpc).toHaveBeenCalledWith('reserve_print_alert', {
      p_cooldown_seconds: 6 * 60 * 60,
      p_reservation_seconds: 5 * 60,
    })
    expect(rpc).toHaveBeenCalledWith('finalize_print_alert', {
      p_alerts: ['2 print jobs are parked as failed'],
    })
    expect(state()).toEqual({ last_sent_at: expect.any(String), reserved_until: null })
  })

  it('suppresses repeat emails inside the cooldown window', async () => {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { rpc } = setup(failingMetrics, null, { last_sent_at: oneHourAgo })

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      healthy: false,
      email: 'skipped',
      suppressed: true,
    })
    expect(sendPrintHealthAlert).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalledWith('finalize_print_alert', expect.anything())
  })

  it('sends again once the cooldown has elapsed', async () => {
    const sevenHoursAgo = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
    const { rpc } = setup(failingMetrics, null, { last_sent_at: sevenHoursAgo })
    sendPrintHealthAlert.mockResolvedValue('sent')

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ healthy: false, email: 'sent', suppressed: false })
    expect(sendPrintHealthAlert).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('finalize_print_alert', expect.anything())
  })

  it('does not start the cooldown when email delivery fails', async () => {
    const { rpc, state } = setup(failingMetrics)
    sendPrintHealthAlert.mockResolvedValue('failed')

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      healthy: false,
      email: 'failed',
      suppressed: false,
    })
    expect(rpc).not.toHaveBeenCalledWith('finalize_print_alert', expect.anything())
    expect(rpc).toHaveBeenCalledWith('release_print_alert')
    expect(state()).toEqual({ last_sent_at: null, reserved_until: null })
  })

  it('allows the next run to retry immediately after a failed delivery', async () => {
    setup(failingMetrics)
    sendPrintHealthAlert.mockResolvedValueOnce('failed').mockResolvedValueOnce('sent')

    const first = await GET(request())
    expect(await first.json()).toMatchObject({ email: 'failed', suppressed: false })

    const second = await GET(request())
    expect(await second.json()).toMatchObject({ email: 'sent', suppressed: false })
    expect(sendPrintHealthAlert).toHaveBeenCalledTimes(2)
  })

  it('sends only one email when two runs overlap', async () => {
    const { rpc } = setup(failingMetrics)
    let resolveSend!: (value: 'sent') => void
    sendPrintHealthAlert.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve
      })
    )

    const first = GET(request())
    await vi.waitFor(() => expect(sendPrintHealthAlert).toHaveBeenCalledTimes(1))

    const second = await GET(request())
    expect(await second.json()).toMatchObject({
      healthy: false,
      email: 'skipped',
      suppressed: true,
    })

    resolveSend('sent')
    const firstResponse = await first
    expect(await firstResponse.json()).toMatchObject({ email: 'sent', suppressed: false })
    expect(sendPrintHealthAlert).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('finalize_print_alert', expect.anything())
  })

  it('returns 500 without emailing when the alert slot cannot be reserved', async () => {
    setup(failingMetrics, null, null, { reserveError: { message: 'rpc down' } })

    const response = await GET(request())

    expect(response.status).toBe(500)
    expect(sendPrintHealthAlert).not.toHaveBeenCalled()
  })

  it('accepts POST as well as GET', async () => {
    setup()
    const response = await POST(request())
    expect(response.status).toBe(200)
  })

  it('returns 500 when the metrics RPC fails', async () => {
    setup(healthyMetrics, { message: 'boom' })

    const response = await GET(request())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Print health check failed' })
  })
})
