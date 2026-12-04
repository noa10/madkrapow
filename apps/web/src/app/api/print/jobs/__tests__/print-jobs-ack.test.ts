import { beforeEach, describe, expect, it, vi } from 'vitest'

const envMock = vi.hoisted(() => ({
  PRINT_BRIDGE_SECRET: 'bridge-secret' as string | undefined,
  PRINT_JOBS_V2: false,
}))

vi.mock('@/lib/validators/env', () => ({ env: envMock }))

const requireRoleMock = vi.fn()
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (...args: unknown[]) => requireRoleMock(...args),
}))

const ackPrintJobMock = vi.fn()
vi.mock('@/lib/printing/ack', () => ({
  ackPrintJob: (...args: unknown[]) => ackPrintJobMock(...args),
}))

const serviceClientMock = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => serviceClientMock(),
}))

const { POST: ackPOST } = await import('../[id]/ack/route')
const { GET: statusGET } = await import('../status/route')

const JOB_ID = '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'
const ORDER_ID = '6a1b2c3d-4e5f-4a1b-8c2d-3e4f5a6b7c8d'
const CLAIM_TOKEN = '7b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e'

const JOB = {
  id: JOB_ID,
  order_id: ORDER_ID,
  job_type: 'receipt',
  status: 'printed',
  attempts: 1,
  available_at: new Date().toISOString(),
  locked_until: null,
  printed_at: new Date().toISOString(),
  last_error: null,
  claimed_by: 'bridge',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
}

function ackRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost/api/print/jobs/${JOB_ID}/ack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

const params = { params: Promise.resolve({ id: JOB_ID }) }

beforeEach(() => {
  envMock.PRINT_BRIDGE_SECRET = 'bridge-secret'
  envMock.PRINT_JOBS_V2 = false
  requireRoleMock.mockReset()
  ackPrintJobMock.mockReset()
  serviceClientMock.mockReset()
})

describe('POST /api/print/jobs/[id]/ack', () => {
  it('accepts the bridge bearer and records a success ack', async () => {
    ackPrintJobMock.mockResolvedValue(JOB)

    const res = await ackPOST(
      ackRequest(
        { success: true, claim_token: CLAIM_TOKEN },
        { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` }
      ) as never,
      params as never
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(requireRoleMock).not.toHaveBeenCalled()
    expect(ackPrintJobMock).toHaveBeenCalledWith(JOB_ID, true, null, CLAIM_TOKEN)
    expect(json).toEqual({
      ok: true,
      job: { id: JOB_ID, status: 'printed', attempts: 1, last_error: null },
    })
  })

  it('accepts a staff session and passes failure details through', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'cashier' } } })
    ackPrintJobMock.mockResolvedValue({ ...JOB, status: 'pending', last_error: 'paper jam' })

    const res = await ackPOST(
      ackRequest(
        { success: false, error: 'paper jam', claim_token: CLAIM_TOKEN },
        { authorization: 'Bearer staff-token' }
      ) as never,
      params as never
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(requireRoleMock).toHaveBeenCalledWith(expect.anything(), [
      'admin',
      'manager',
      'cashier',
      'kitchen',
    ])
    expect(ackPrintJobMock).toHaveBeenCalledWith(JOB_ID, false, 'paper jam', CLAIM_TOKEN)
    expect(json.job).toMatchObject({ status: 'pending', last_error: 'paper jam' })
  })

  it('rejects a caller that is neither the bridge nor staff', async () => {
    requireRoleMock.mockResolvedValue({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })

    const res = await ackPOST(
      ackRequest({ success: true, claim_token: CLAIM_TOKEN }) as never,
      params as never
    )

    expect(res.status).toBe(401)
    expect(ackPrintJobMock).not.toHaveBeenCalled()
  })

  it('rejects a body without a boolean success', async () => {
    ackPrintJobMock.mockResolvedValue(JOB)

    const res = await ackPOST(
      ackRequest(
        { success: 'yes', claim_token: CLAIM_TOKEN },
        { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` }
      ) as never,
      params as never
    )

    expect(res.status).toBe(400)
    expect(ackPrintJobMock).not.toHaveBeenCalled()
  })

  it('rejects a body without the claim token instead of leaving the lease hanging', async () => {
    ackPrintJobMock.mockResolvedValue(JOB)

    const res = await ackPOST(
      ackRequest(
        { success: true },
        { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` }
      ) as never,
      params as never
    )

    expect(res.status).toBe(400)
    expect(ackPrintJobMock).not.toHaveBeenCalled()
  })

  it('rejects a non-uuid job id before touching the queue', async () => {
    const res = await ackPOST(
      ackRequest(
        { success: true, claim_token: CLAIM_TOKEN },
        { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` }
      ) as never,
      { params: Promise.resolve({ id: 'order-1:receipt' }) } as never
    )

    expect(res.status).toBe(400)
    expect(ackPrintJobMock).not.toHaveBeenCalled()
  })

  it('404s when the job does not exist', async () => {
    ackPrintJobMock.mockResolvedValue(null)

    const res = await ackPOST(
      ackRequest(
        { success: true, claim_token: CLAIM_TOKEN },
        { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` }
      ) as never,
      params as never
    )

    expect(res.status).toBe(404)
  })
})

describe('GET /api/print/jobs/status', () => {
  it('returns at most 20 jobs for one order, newest first from the RPC', async () => {
    envMock.PRINT_JOBS_V2 = true
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'manager' } } })
    const rows = Array.from({ length: 25 }, (_, i) => ({
      ...JOB,
      id: `${i}`,
      claim_token: CLAIM_TOKEN,
    }))
    const rpc = vi.fn().mockResolvedValue({ data: rows, error: null })
    serviceClientMock.mockReturnValue({ rpc })

    const res = await statusGET(
      new Request(`http://localhost/api/print/jobs/status?order_id=${ORDER_ID}`) as never
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('get_print_jobs', { p_order_id: ORDER_ID })
    expect(json.jobs).toHaveLength(20)
    // The lease token authorises an ack and must never reach a staff client.
    expect(json.jobs[0]).not.toHaveProperty('claim_token')
  })

  it('requires a valid order_id', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'manager' } } })

    const res = await statusGET(
      new Request('http://localhost/api/print/jobs/status?order_id=nope') as never
    )

    expect(res.status).toBe(400)
    expect(serviceClientMock).not.toHaveBeenCalled()
  })

  it('reports whether the durable queue is enabled and skips the query when off', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'manager' } } })
    serviceClientMock.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    })

    const disabled = await (
      await statusGET(
        new Request(`http://localhost/api/print/jobs/status?order_id=${ORDER_ID}`) as never
      )
    ).json()
    expect(disabled.enabled).toBe(false)
    // The flag-off path must not pay a queue query (or fail on one).
    expect(serviceClientMock).not.toHaveBeenCalled()

    envMock.PRINT_JOBS_V2 = true
    const enabled = await (
      await statusGET(
        new Request(`http://localhost/api/print/jobs/status?order_id=${ORDER_ID}`) as never
      )
    ).json()
    expect(enabled.enabled).toBe(true)
    expect(serviceClientMock).toHaveBeenCalled()
  })

  it('rejects anonymous callers', async () => {
    requireRoleMock.mockResolvedValue({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })

    const res = await statusGET(
      new Request(`http://localhost/api/print/jobs/status?order_id=${ORDER_ID}`) as never
    )

    expect(res.status).toBe(401)
  })
})
