import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const { requireRole, getServiceClient, envState } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  getServiceClient: vi.fn(),
  envState: { PRINT_JOBS_V2: true },
}))
vi.mock('@/lib/admin/require-role', () => ({ requireRole }))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient }))
vi.mock('@/lib/validators/env', () => ({ env: envState }))

import { GET } from '../route'

const request = () => new Request('http://localhost/api/admin/print/metrics') as never

const metrics = {
  since: '2026-12-05T00:00:00.000Z',
  generated_at: '2026-12-06T00:00:00.000Z',
  jobs: { pending: 1, printing: 0, printed: 10, failed: 2 },
  events: { claimed: 12, printed: 10, ack_failed: 1, lease_expired: 0, retried: 1 },
  oldest_pending_age_seconds: 42,
  stuck_leases: 0,
}

function setup(options: {
  roleError?: NextResponse
  rpcData?: unknown
  rpcError?: { message: string } | null
} = {}) {
  const { roleError, rpcData = metrics, rpcError = null } = options

  requireRole.mockResolvedValue(
    roleError
      ? { error: roleError }
      : { user: { id: 'staff-user', app_metadata: { role: 'admin' } }, supabase: {} }
  )

  const rpc = vi.fn().mockResolvedValue({ data: rpcData, error: rpcError })
  getServiceClient.mockReturnValue({ rpc })
  return rpc
}

describe('GET /api/admin/print/metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    envState.PRINT_JOBS_V2 = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('returns the role guard response when the caller is not staff', async () => {
    const denied = NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    setup({ roleError: denied })

    const response = await GET(request())

    expect(response.status).toBe(403)
    expect(getServiceClient).not.toHaveBeenCalled()
  })

  it('returns an empty payload while PRINT_JOBS_V2 is off', async () => {
    envState.PRINT_JOBS_V2 = false
    const rpc = setup()

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, enabled: false, metrics: null })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns the metrics snapshot', async () => {
    const rpc = setup()

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, enabled: true, metrics })
    expect(rpc).toHaveBeenCalledWith('get_print_job_metrics', {
      p_since: expect.any(String),
    })
  })

  it('returns 500 when the metrics RPC fails', async () => {
    setup({ rpcError: { message: 'boom' } })

    const response = await GET(request())

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to load print metrics' })
  })
})
