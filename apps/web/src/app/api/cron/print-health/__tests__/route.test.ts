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
  events: { claimed: 12, printed: 12, ack_failed: 0, lease_expired: 0, retried: 0 },
  oldest_pending_age_seconds: 0,
  stuck_leases: 0,
}

const failingMetrics = {
  ...healthyMetrics,
  jobs: { ...healthyMetrics.jobs, failed: 2 },
}

function setup(rpcData: unknown = healthyMetrics, rpcError: { message: string } | null = null) {
  const rpc = vi.fn().mockResolvedValue({ data: rpcData, error: rpcError })
  getServiceClient.mockReturnValue({ rpc })
  return rpc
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

  it('reports healthy without sending an email', async () => {
    const rpc = setup()

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ healthy: true, email: 'skipped' })
    expect(sendPrintHealthAlert).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('get_print_job_metrics', { p_since: expect.any(String) })
  })

  it('sends an alert when a job is parked as failed', async () => {
    setup(failingMetrics)
    sendPrintHealthAlert.mockResolvedValue('sent')

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      healthy: false,
      email: 'sent',
      alerts: ['2 print jobs are parked as failed'],
    })
    expect(sendPrintHealthAlert).toHaveBeenCalledWith(
      failingMetrics,
      expect.objectContaining({ healthy: false })
    )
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
