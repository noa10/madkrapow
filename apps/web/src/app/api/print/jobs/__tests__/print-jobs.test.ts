import { describe, it, expect, vi, beforeEach } from 'vitest'

const envMock = vi.hoisted(() => ({
  PRINT_BRIDGE_SECRET: 'bridge-secret' as string | undefined,
  PRINT_JOBS_V2: true as boolean,
  STORE_ADDRESS: '123 Thai Food Street, Shah Alam',
  STORE_PHONE: '+60123456789',
}))
vi.mock('@/lib/validators/env', () => ({ env: envMock }))

const serviceClientMock = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => serviceClientMock(),
}))

const requireRoleMock = vi.fn()
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (...args: unknown[]) => requireRoleMock(...args),
}))

const { GET: claimGET } = await import('../../jobs/claim/route')
const { GET: claimStaffGET } = await import('../../jobs/claim-staff/route')
const { POST: renderPOST } = await import('../../jobs/render/route')

const ORDER_ID = '6a1b2c3d-4e5f-4a1b-8c2d-3e4f5a6b7c8d'

const ORDER_ROW = {
  id: ORDER_ID,
  order_number: 'MKTEST1',
  source: 'counter',
  status: 'paid',
  created_at: new Date(Date.now() - 60_000).toISOString(),
  updated_at: new Date(Date.now() - 60_000).toISOString(),
  customer_name: null,
  subtotal_cents: 1250,
  total_cents: 1250,
  notes: null,
  delivery_type: 'self_pickup',
}

const ITEM_ROW = {
  id: 'oi-1',
  menu_item_name: 'Nasi Lemak',
  menu_item_price_cents: 1250,
  quantity: 1,
  line_total_cents: 1250,
  notes: null,
}

const JOB_ROWS = [
  { id: 'job-1', order_id: ORDER_ID, job_type: 'kitchen_docket', claim_token: 'token-1' },
  { id: 'job-2', order_id: ORDER_ID, job_type: 'receipt', claim_token: 'token-2' },
]

interface Opts {
  /** Returned by loadPrintOrder's `orders` lookup (claim rendering + reprints). */
  orderRow?: unknown
  /** Rows the claim RPC returns, already leased to the caller. */
  rpcJobs?: Array<Record<string, unknown>>
  /** Fail the claim RPC (e.g. a Postgres connection error). */
  rpcError?: { message: string } | null
}

interface MockBuilder {
  select: (cols?: string) => MockBuilder
  eq: (col: string, val: unknown) => MockBuilder
  in: (col: string, vals: unknown[]) => MockBuilder
  order: (col: string, opts?: unknown) => MockBuilder
  limit: (n: number) => MockBuilder
  range: () => Promise<{ data: unknown; error: null }>
  maybeSingle: () => Promise<{ data: unknown; error: null }>
  then: (resolve: (v: { data: unknown; error: null }) => void) => void
}

/**
 * The claim path leases through the claim_print_jobs RPC; loadPrintOrder and
 * the reprint renderer read through PostgREST. The queue's own semantics
 * (windows, leases, marker independence) are probed in SQL
 * (supabase/tests/print_jobs.test.sql), so this mock only serves reads.
 */
function buildMockClient(opts: Opts = {}) {
  const rpcCalls: Array<{ fn: string; args: unknown }> = []
  return {
    rpcCalls,
    rpc(fn: string, args: unknown) {
      rpcCalls.push({ fn, args })
      if (fn === 'claim_print_jobs') {
        return Promise.resolve({
          data: opts.rpcError ? null : (opts.rpcJobs ?? []),
          error: opts.rpcError ?? null,
        })
      }
      // ack_print_job and anything else succeed silently.
      return Promise.resolve({ data: null, error: null })
    },
    from(table: string) {
      const builder: MockBuilder = {
        select(_cols?: string) {
          return builder
        },
        eq(_col: string, _val: unknown) {
          return builder
        },
        in(_col: string, _vals: unknown[]) {
          return builder
        },
        order(_col: string, _opts?: unknown) {
          return builder
        },
        limit(_n: number) {
          return builder
        },
        range: async () => ({
          data: table === 'payments' ? [{ method: 'cash', raw: null }] : null,
          error: null,
        }),
        maybeSingle: async () => ({
          data: table === 'orders' ? (opts.orderRow ?? null) : null,
          error: null,
        }),
        then(resolve: (v: { data: unknown; error: null }) => void) {
          if (table === 'order_items') resolve({ data: [ITEM_ROW], error: null })
          else if (table === 'order_item_modifiers') resolve({ data: [], error: null })
          else if (table === 'payments') resolve({ data: [{ method: 'cash', raw: null }], error: null })
          else resolve({ data: null, error: null })
        },
      }
      return builder
    },
  }
}

function bridgeRequest(url: string): Request {
  return new Request(url, {
    headers: { authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` },
  }) as unknown as Request
}

beforeEach(() => {
  envMock.PRINT_BRIDGE_SECRET = 'bridge-secret'
  envMock.PRINT_JOBS_V2 = true
})

describe('GET /api/print/jobs/claim', () => {
  it('leases from the queue RPC and renders ESC/POS bytes with the claim tokens', async () => {
    const client = buildMockClient({ orderRow: ORDER_ROW, rpcJobs: JOB_ROWS })
    serviceClientMock.mockReturnValue(client)

    const res = await claimGET(bridgeRequest('http://localhost/api/print/jobs/claim') as never)
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.jobs.map((job: { type: string }) => job.type)).toEqual(['kitchen_docket', 'receipt'])
    for (const job of json.jobs) {
      expect(job.bytes).toEqual(expect.any(String))
      // Base64 decodes and starts with ESC @.
      expect(Array.from(Buffer.from(job.bytes, 'base64')).slice(0, 2)).toEqual([0x1b, 0x40])
    }
    expect(
      json.jobs.map((job: { job_id: string; claim_token: string }) => [job.job_id, job.claim_token])
    ).toEqual([
      ['job-1', 'token-1'],
      ['job-2', 'token-2'],
    ])
    expect(client.rpcCalls).toEqual([
      { fn: 'claim_print_jobs', args: { p_channel: 'bridge', p_limit: 3 } },
    ])
  })

  it('leases one job at a time with the staff channel for the merchant app', async () => {
    requireRoleMock.mockResolvedValue({ role: 'cashier' })
    const client = buildMockClient({ orderRow: ORDER_ROW, rpcJobs: [JOB_ROWS[0]] })
    serviceClientMock.mockReturnValue(client)

    const res = await claimStaffGET(
      new Request('http://localhost/api/print/jobs/claim-staff', {
        headers: { authorization: 'Bearer staff-token' },
      }) as never
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.jobs).toHaveLength(1)
    expect(client.rpcCalls).toEqual([
      { fn: 'claim_print_jobs', args: { p_channel: 'staff', p_limit: 1 } },
    ])
  })

  it('acks a leased job as failed when it cannot render, and omits it', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const client = buildMockClient({ orderRow: null, rpcJobs: [JOB_ROWS[0]] })
      serviceClientMock.mockReturnValue(client)

      const res = await claimGET(bridgeRequest('http://localhost/api/print/jobs/claim') as never)
      const json = await res.json()

      expect(res.status).toBe(200)
      expect(json.jobs).toHaveLength(0)
      expect(client.rpcCalls).toEqual([
        { fn: 'claim_print_jobs', args: { p_channel: 'bridge', p_limit: 3 } },
        {
          fn: 'ack_print_job',
          args: {
            p_job_id: 'job-1',
            p_success: false,
            p_error: 'Order not found while rendering print job',
            p_claim_token: 'token-1',
          },
        },
      ])
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('claims nothing while PRINT_JOBS_V2 is off (pause switch)', async () => {
    envMock.PRINT_JOBS_V2 = false
    const client = buildMockClient({ orderRow: ORDER_ROW, rpcJobs: JOB_ROWS })
    serviceClientMock.mockReturnValue(client)

    const res = await claimGET(bridgeRequest('http://localhost/api/print/jobs/claim') as never)
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.jobs).toHaveLength(0)
    expect(client.rpcCalls).toHaveLength(0)
  })

  it('returns 500 when the queue RPC fails', async () => {
    const client = buildMockClient({ rpcError: { message: 'connection failure' } })
    serviceClientMock.mockReturnValue(client)

    const res = await claimGET(bridgeRequest('http://localhost/api/print/jobs/claim') as never)
    const json = await res.json()

    expect(res.status).toBe(500)
    expect(json.error).toContain('connection failure')
  })

  it('rejects a wrong bridge secret with 401', async () => {
    const res = await claimGET(
      new Request('http://localhost/api/print/jobs/claim', {
        headers: { authorization: 'Bearer wrong' },
      }) as never
    )
    expect(res.status).toBe(401)
  })

  it('fails closed in production when no secret is configured', async () => {
    envMock.PRINT_BRIDGE_SECRET = undefined
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const res = await claimGET(new Request('http://localhost/api/print/jobs/claim') as never)
      expect(res.status).toBe(503)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('POST /api/print/jobs/render', () => {
  const body = { order_id: ORDER_ID, type: 'receipt', reprint: true }

  it('renders bytes for staff reprints with a REPRINT watermark', async () => {
    requireRoleMock.mockResolvedValue({ user: { id: 'u1', app_metadata: { role: 'cashier' } } })
    const client = buildMockClient({ orderRow: ORDER_ROW })
    serviceClientMock.mockReturnValue(client)

    const res = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }) as never
    )
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.order_number).toBe('MKTEST1')
    expect(json.reprint).toBe(true)
    const text = Buffer.from(json.bytes, 'base64').toString('latin1')
    expect(text).toContain('** REPRINT **')
    expect(text).toContain('Nasi Lemak')
  })

  it('404s for unknown orders', async () => {
    requireRoleMock.mockResolvedValue({ user: { id: 'u1', app_metadata: { role: 'cashier' } } })
    serviceClientMock.mockReturnValue(buildMockClient({}))

    const res = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }) as never
    )
    expect(res.status).toBe(404)
  })

  it('returns 503 rather than an unhandled error when loading print data fails', async () => {
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'cashier' } } })
    const client = buildMockClient({ orderRow: ORDER_ROW })
    const originalFrom = client.from
    client.from = (table: string) => {
      if (table === 'payments') throw new Error('payments unavailable')
      return originalFrom(table)
    }
    serviceClientMock.mockReturnValue(client)
    const res = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', authorization: 'Bearer staff-token' },
      }) as never
    )
    expect(res.status).toBe(503)
  })

  it('enforces kitchen queue visibility for staff while retaining bridge access', async () => {
    const delivered = { ...ORDER_ROW, status: 'delivered' }
    requireRoleMock.mockResolvedValue({ user: { app_metadata: { role: 'kitchen' } } })
    serviceClientMock.mockReturnValue(buildMockClient({ orderRow: delivered }))
    const staffRes = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', authorization: 'Bearer staff-token' },
      }) as never
    )
    expect(staffRes.status).toBe(404)

    serviceClientMock.mockReturnValue(buildMockClient({ orderRow: delivered }))
    const bridgeRes = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}` },
      }) as never
    )
    expect(bridgeRes.status).toBe(200)
  })

  it('accepts the bridge secret in place of a staff session', async () => {
    requireRoleMock.mockClear()
    const client = buildMockClient({ orderRow: ORDER_ROW })
    serviceClientMock.mockReturnValue(client)

    const res = await renderPOST(
      new Request('http://localhost/api/print/jobs/render', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          authorization: `Bearer ${envMock.PRINT_BRIDGE_SECRET}`,
        },
      }) as never
    )
    expect(res.status).toBe(200)
    expect(requireRoleMock).not.toHaveBeenCalled()
  })
})
