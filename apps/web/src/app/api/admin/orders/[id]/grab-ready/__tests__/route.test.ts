import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requireRole, getServiceClient } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  getServiceClient: vi.fn(),
}))
vi.mock('@/lib/admin/require-role', () => ({ requireRole }))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient }))

import { GET } from '../route'

const id = '11111111-1111-4111-8111-111111111111'
const context = { params: Promise.resolve({ id }) }
const request = () =>
  new Request(`http://localhost/api/admin/orders/${id}/grab-ready`) as never

function setup(options: {
  orderStatus?: string
  claim?: { state: string; updated_at: string } | null
  channel?: Record<string, unknown> | null
  channelError?: { message: string } | null
  claimError?: { message: string } | null
  role?: string
} = {}) {
  const {
    orderStatus = 'ready',
    claim = null,
    channel = { external_order_id: 'g', orders: { status: orderStatus } },
    channelError = null,
    claimError = null,
    role = 'admin',
  } = options

  const client = {
    from: (table: string) => {
      if (table === 'channel_orders') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: channel, error: channelError }),
              }),
            }),
          }),
        }
      }
      if (table === 'grabfood_ready_claims') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: claim, error: claimError }),
            }),
          }),
        }
      }
      throw new Error(`Unexpected table ${table}`)
    },
  }

  requireRole.mockResolvedValue({
    user: { id: 'staff-user', app_metadata: { role } },
    supabase: client,
  })
  getServiceClient.mockReturnValue(client)
  return client
}

describe('GET /api/admin/orders/[id]/grab-ready', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('reports a sent claim as settled', async () => {
    setup({ claim: { state: 'sent', updated_at: new Date().toISOString() } })

    const response = await GET(request(), context as never)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      state: 'sent',
      needsReview: false,
      canRetry: false,
    })
  })

  it('reports a failed claim as needing a retry', async () => {
    setup({ claim: { state: 'failed', updated_at: new Date().toISOString() } })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'failed',
      needsReview: true,
      canRetry: true,
    })
  })

  it('treats a stale pending claim as needing review', async () => {
    setup({
      claim: {
        state: 'pending',
        updated_at: new Date(Date.now() - 3 * 60_000).toISOString(),
      },
    })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'pending',
      stale: true,
      needsReview: true,
    })
  })

  it('does not flag a fresh pending claim', async () => {
    setup({ claim: { state: 'pending', updated_at: new Date().toISOString() } })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'pending',
      stale: false,
      needsReview: false,
    })
  })

  it('reports a missing claim for a locally ready order', async () => {
    setup({ claim: null })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'none',
      needsReview: true,
      canRetry: true,
    })
  })

  it('does not offer a retry on a cancelled order', async () => {
    setup({
      orderStatus: 'cancelled',
      claim: { state: 'failed', updated_at: new Date().toISOString() },
    })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'failed',
      canRetry: false,
    })
  })

  it('does not offer a retry after the order is delivered', async () => {
    setup({
      orderStatus: 'delivered',
      claim: { state: 'failed', updated_at: new Date().toISOString() },
    })

    const response = await GET(request(), context as never)

    expect(await response.json()).toMatchObject({
      state: 'failed',
      needsReview: true,
      canRetry: false,
    })
  })

  it('returns 404 for a non-Grab order', async () => {
    setup({ channel: null })

    const response = await GET(request(), context as never)

    expect(response.status).toBe(404)
  })

  it('fails closed when the channel lookup fails', async () => {
    setup({ channelError: { message: 'connection reset' } })

    const response = await GET(request(), context as never)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(JSON.stringify(body)).not.toContain('connection reset')
  })

  it('fails closed when the claim lookup fails', async () => {
    setup({ claimError: { message: 'connection reset' } })

    const response = await GET(request(), context as never)

    expect(response.status).toBe(503)
  })

  it('uses the staff role gate', async () => {
    setup()

    await GET(request(), context as never)

    expect(requireRole).toHaveBeenCalledWith(expect.anything(), [
      'admin',
      'manager',
      'kitchen',
      'cashier',
    ])
  })
})
