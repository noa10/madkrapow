import { beforeEach, describe, expect, it, vi } from 'vitest'

const requireRoleMock = vi.fn()
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (...args: unknown[]) => requireRoleMock(...args),
}))

const retryPrintJobMock = vi.fn()
const resolveUncertainPrintJobMock = vi.fn()
vi.mock('@/lib/printing/retry', () => ({
  retryPrintJob: (...args: unknown[]) => retryPrintJobMock(...args),
  resolveUncertainPrintJob: (...args: unknown[]) => resolveUncertainPrintJobMock(...args),
}))

const retryRoute = await import('../[id]/retry/route')
const { POST: retryPOST } = retryRoute

const JOB_ID = '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'
const ORDER_ID = '6a1b2c3d-4e5f-4a1b-8c2d-3e4f5a6b7c8d'

const JOB = {
  id: JOB_ID,
  order_id: ORDER_ID,
  job_type: 'receipt',
  status: 'failed',
  attempts: 5,
  available_at: new Date().toISOString(),
  locked_until: null,
  printed_at: null,
  last_error: 'printer offline',
  claimed_by: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
}

const params = { params: Promise.resolve({ id: JOB_ID }) }

function retryRequest(): Request {
  return new Request(`http://localhost/api/print/jobs/${JOB_ID}/retry`, { method: 'POST' })
}

beforeEach(() => {
  requireRoleMock.mockReset()
  retryPrintJobMock.mockReset()
  resolveUncertainPrintJobMock.mockReset()
})

describe('POST /api/print/jobs/[id]/retry', () => {
  it('requeues a failed job for staff and returns the compact job shape', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'cashier' } } })
    retryPrintJobMock.mockResolvedValue({
      ...JOB,
      status: 'pending',
      attempts: 0,
      last_error: null,
    })

    const res = await retryPOST(retryRequest() as never, params as never)
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(requireRoleMock).toHaveBeenCalledWith(expect.anything(), [
      'admin',
      'manager',
      'cashier',
      'kitchen',
    ])
    expect(retryPrintJobMock).toHaveBeenCalledWith(JOB_ID)
    expect(json).toEqual({
      ok: true,
      job: { id: JOB_ID, status: 'pending', attempts: 0, last_error: null },
    })
  })

  it('rejects anonymous callers before touching the queue', async () => {
    requireRoleMock.mockResolvedValue({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })

    const res = await retryPOST(retryRequest() as never, params as never)

    expect(res.status).toBe(401)
    expect(retryPrintJobMock).not.toHaveBeenCalled()
  })

  it('rejects a non-uuid job id', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'admin' } } })

    const res = await retryPOST(retryRequest() as never, {
      params: Promise.resolve({ id: 'order-1:receipt' }),
    } as never)

    expect(res.status).toBe(400)
    expect(retryPrintJobMock).not.toHaveBeenCalled()
  })

  it('404s when the job does not exist', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'manager' } } })
    retryPrintJobMock.mockResolvedValue(null)

    const res = await retryPOST(retryRequest() as never, params as never)

    expect(res.status).toBe(404)
  })

  it('returns a non-failed job unchanged instead of resetting it', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'kitchen' } } })
    retryPrintJobMock.mockResolvedValue({ ...JOB, status: 'printing', attempts: 2, last_error: null })

    const res = await retryPOST(retryRequest() as never, params as never)
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.job).toEqual({ id: JOB_ID, status: 'printing', attempts: 2, last_error: null })
  })

  it('surfaces an RPC failure as a 500', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'admin' } } })
    retryPrintJobMock.mockRejectedValue(new Error('database unavailable'))

    const res = await retryPOST(retryRequest() as never, params as never)

    expect(res.status).toBe(500)
  })

  it('requires an explicit review for an uncertain print', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'manager' } } })
    retryPrintJobMock.mockResolvedValue({ ...JOB, last_error: 'PRINT_OUTCOME_UNCERTAIN: No ack' })
    const result = await retryPOST(retryRequest() as never, params as never)
    expect(result.status).toBe(409)
    expect(resolveUncertainPrintJobMock).not.toHaveBeenCalled()
  })

  it('relays a deliberate observed-state review', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'cashier' } } })
    resolveUncertainPrintJobMock.mockResolvedValue({ ...JOB, status: 'printed', last_error: null })
    const expected_updated_at = '2026-12-13T16:10:05.000+00:00'
    const reviewed = new Request(retryRequest().url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution: 'verified_printed', expected_updated_at }),
    })
    const result = await retryPOST(reviewed as never, params as never)
    expect(result.status).toBe(200)
    expect(resolveUncertainPrintJobMock).toHaveBeenCalledWith(JOB_ID, 'verified_printed', expected_updated_at)
  })

  it('only exports POST', () => {
    expect('GET' in retryRoute).toBe(false)
  })
})
