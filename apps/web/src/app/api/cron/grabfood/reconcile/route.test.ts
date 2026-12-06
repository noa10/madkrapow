import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  channelOrders: [] as Array<Record<string, unknown>>,
  readyOrders: [] as Array<Record<string, unknown>>,
  grabOrders: [] as Array<Record<string, unknown>>,
  apply: { ok: true, applied: [] as string[], status: 'ready', contended: false } as
    | { ok: true; applied: string[]; status: string; contended: boolean }
    | { ok: false; reason: 'missing' | 'contended'; applied: string[]; status: string },
  updates: [] as Array<{ table: string; patch: Record<string, unknown> }>,
  applyCalls: [] as Array<[string, string, string]>,
  listError: null as null | Error,
  updateError: null as null | Error,
  disabled: null as null | { error: string },
}))

vi.mock('@/lib/validators/env', () => ({
  env: { CRON_SECRET: 'secret', GRABFOOD_MERCHANT_ID: 'merchant', GRABFOOD_ENV: 'production' },
}))
vi.mock('@/lib/grabfood/guard', () => ({
  requireGrabFoodEnabled: () => state.disabled,
}))
vi.mock('@/lib/grabfood/client', () => ({
  createGrabFoodClient: () => ({
    isMock: false,
    listAllOrders: async () => {
      if (state.listError) throw state.listError
      return { orders: state.grabOrders }
    },
  }),
}))
vi.mock('@/app/api/integrations/grabfood/webhooks/handlers', () => ({
  applyGrabStateTransitions: async (_db: unknown, orderId: string, from: string, to: string) => {
    state.applyCalls.push([orderId, from, to])
    return state.apply
  },
}))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient: () => fakeDb }))

class Query {
  private op: 'select' | 'update' = 'select'
  private patch: Record<string, unknown> | null = null

  constructor(private readonly table: string) {}

  select() {
    return this
  }

  update(patch: Record<string, unknown>) {
    this.op = 'update'
    this.patch = patch
    return this
  }

  eq() {
    return this
  }

  gte() {
    return this
  }

  lt() {
    return this
  }

  order() {
    return this
  }

  limit() {
    return this
  }

  async run() {
    if (this.op === 'update') {
      state.updates.push({ table: this.table, patch: this.patch ?? {} })
      return { data: null, error: state.updateError }
    }
    if (this.table === 'channel_orders') return { data: state.channelOrders, error: null }
    return { data: state.readyOrders, error: null }
  }

  then<T>(resolve: (value: unknown) => T, reject?: (reason: unknown) => T) {
    return this.run().then(resolve, reject)
  }
}

const fakeDb = { from: (table: string) => new Query(table) }

const { POST } = await import('./route')

const request = (query = '?date=2026-12-06', auth = 'Bearer secret') =>
  new Request(`http://localhost/api/cron/grabfood/reconcile${query}`, {
    method: 'POST',
    headers: { authorization: auth },
  }) as Parameters<typeof POST>[0]

beforeEach(() => {
  state.channelOrders = [
    {
      external_order_id: 'GF-1',
      external_order_number: 'GF-678',
      external_status: 'ACCEPTED',
      orders: { id: 'order-1', status: 'ready', subtotal_cents: 1800, discount_cents: 0, total_cents: 1800 },
    },
  ]
  state.readyOrders = []
  state.grabOrders = [
    {
      orderID: 'GF-1',
      orderState: 'DELIVERED',
      price: { subtotal: 1800, merchantFundPromo: 0 },
    },
  ]
  state.apply = { ok: true, applied: ['picked_up', 'delivered'], status: 'delivered', contended: false }
  state.updates = []
  state.applyCalls = []
  state.listError = null
  state.updateError = null
  state.disabled = null
  vi.restoreAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GrabFood reconcile cron', () => {
  it('rejects unauthorized requests before touching Grab', async () => {
    expect((await POST(request('?date=2026-12-06', 'Bearer wrong'))).status).toBe(401)
    expect(state.applyCalls).toHaveLength(0)
  })

  it('catches a local order up to the state Grab actually reports', async () => {
    const body = await (await POST(request())).json()
    expect(state.applyCalls).toEqual([['order-1', 'ready', 'DELIVERED']])
    expect(body.status_fixes).toEqual([
      { order: 'GF-678', from: 'ready', to: 'delivered', grab_state: 'DELIVERED' },
    ])
    expect(state.updates).toContainEqual({
      table: 'channel_orders',
      patch: { external_status: 'DELIVERED' },
    })
    expect(body.ok).toBe(true)
  })

  it('leaves money intact and reports a mismatch instead of repairing it', async () => {
    state.grabOrders[0].price = { subtotal: 1700, merchantFundPromo: 0 }
    const body = await (await POST(request())).json()
    expect(body.reports[0].mismatches).toEqual([
      { order: 'GF-678', field: 'subtotal', grab: 1700, local: 1800 },
      { order: 'GF-678', field: 'total', grab: 1700, local: 1800 },
    ])
  })

  it('reports a contended transition instead of claiming success', async () => {
    state.apply = { ok: false, reason: 'contended', applied: [], status: 'ready' }
    const body = await (await POST(request())).json()
    expect(body.reports[0].status_conflicts).toEqual([
      { order: 'GF-678', status: 'ready', grab_state: 'DELIVERED', reason: 'contended' },
    ])
    expect(body.ok).toBe(false)
    // The Grab state is still recorded; the order status is left alone.
    expect(state.updates).toEqual([
      { table: 'channel_orders', patch: { external_status: 'DELIVERED' } },
    ])
  })

  it('refreshes the recorded Grab state for an order that is already terminal', async () => {
    state.channelOrders[0].orders = {
      id: 'order-1',
      status: 'delivered',
      subtotal_cents: 1800,
      discount_cents: 0,
      total_cents: 1800,
    }
    const body = await (await POST(request())).json()
    expect(state.applyCalls).toHaveLength(0)
    expect(state.updates).toEqual([
      { table: 'channel_orders', patch: { external_status: 'DELIVERED' } },
    ])
    expect(body.status_fixes).toEqual([])
  })

  it('flags GrabFood tickets stranded in ready past Grab ready time', async () => {
    state.readyOrders = [
      {
        id: 'order-2',
        display_code: 'MK-496',
        created_at: '2026-12-06T05:14:31.020Z',
        channel_orders: [
          { raw_payload: { orderReadyEstimation: { maxOrderReadyTime: '2026-12-06T05:59:28.874Z' } } },
        ],
      },
    ]
    const body = await (await POST(request())).json()
    expect(body.stale_ready).toEqual([
      { order: 'MK-496', minutes_late: expect.any(Number), critical: true },
    ])
    expect(body.stale_ready[0].minutes_late).toBeGreaterThan(60)
    expect(body.ok).toBe(false)
  })

  it('does not flag a ready ticket that is merely waiting for a rider', async () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString()
    state.readyOrders = [
      {
        id: 'order-3',
        display_code: 'MK-999',
        created_at: recent,
        channel_orders: [{ raw_payload: { orderReadyEstimation: { maxOrderReadyTime: recent } } }],
      },
    ]
    const body = await (await POST(request())).json()
    expect(body.stale_ready).toEqual([])
  })

  it('reports a Grab order that never landed locally', async () => {
    state.channelOrders = []
    const body = await (await POST(request())).json()
    expect(body.reports[0].missing_locally).toEqual([
      expect.objectContaining({ order: 'GF-1' }),
    ])
    // The alert has to name the order, not just its ID.
    expect(body.reports[0].missing_locally[0]).toEqual(
      expect.objectContaining({ state: 'DELIVERED', total: 1800 })
    )
  })

  it('does not move external_status backwards on a cached Grab answer', async () => {
    // Grab may serve List Orders from a 30-minute cache. A real callback has
    // already pushed the order further along than this run can see.
    state.channelOrders[0].external_status = 'COLLECTED'
    state.grabOrders[0].orderState = 'ACCEPTED'
    state.apply = { ok: true, applied: [], status: 'ready', contended: false }
    const body = await (await POST(request())).json()
    expect(state.updates).toEqual([])
    expect(body.ok).toBe(true)
  })

  it('still records a cancellation over a later state', async () => {
    state.channelOrders[0].external_status = 'ACCEPTED'
    state.grabOrders[0].orderState = 'CANCELLED'
    state.apply = { ok: true, applied: ['cancelled'], status: 'cancelled', contended: false }
    await POST(request())
    expect(state.updates).toEqual([
      { table: 'channel_orders', patch: { external_status: 'CANCELLED' } },
    ])
  })

  it('surfaces a failed write instead of swallowing it', async () => {
    state.updateError = new Error('connection reset')
    const body = await (await POST(request())).json()
    expect(body.reports[0].errors).toEqual([
      'GF-678: external_status update failed: connection reset',
    ])
    expect(body.ok).toBe(false)
  })

  it('skips entirely when the GrabFood kill switch is off', async () => {
    state.disabled = { error: 'GrabFood integration is disabled' }
    const res = await POST(request())
    const body = await res.json()
    expect(body.skipped).toBe(true)
    expect(state.applyCalls).toHaveLength(0)
    expect(state.updates).toEqual([])
  })

  it('marks a ticket far past its ready deadline as critical', async () => {
    state.readyOrders = [
      {
        id: 'order-4',
        display_code: 'MK-786',
        created_at: '2026-12-06T05:26:07.000Z',
        channel_orders: [
          { raw_payload: { orderReadyEstimation: { maxOrderReadyTime: '2026-12-06T06:11:05.000Z' } } },
        ],
      },
    ]
    const body = await (await POST(request())).json()
    expect(body.stale_ready[0].critical).toBe(true)
    expect(body.ok).toBe(false)
  })

  it('warns, but does not fail, on a ticket merely waiting for a rider', async () => {
    const readyDeadline = new Date(Date.now() - 90 * 60_000).toISOString()
    state.readyOrders = [
      {
        id: 'order-5',
        display_code: 'MK-900',
        created_at: readyDeadline,
        channel_orders: [
          { raw_payload: { orderReadyEstimation: { maxOrderReadyTime: readyDeadline } } },
        ],
      },
    ]
    const body = await (await POST(request())).json()
    expect(body.stale_ready).toEqual([
      { order: 'MK-900', minutes_late: expect.any(Number), critical: false },
    ])
    expect(body.ok).toBe(true)
  })
})
