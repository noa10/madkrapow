import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  existingChannelOrder: null as Record<string, unknown> | null,
  localStatus: 'pending',
  grabOrders: [] as Array<Record<string, unknown>>,
  importResult: { status: 'created', order_id: 'order-1' } as Record<string, unknown>,
  importCalls: [] as Array<[string, string]>,
  applyCalls: [] as Array<[string, string, string]>,
  disabled: null as null | { error: string },
  isMock: false,
}))

vi.mock('@/lib/validators/env', () => ({
  env: { CRON_SECRET: 'secret', GRABFOOD_MERCHANT_ID: 'merchant', GRABFOOD_ENV: 'production' },
}))
vi.mock('@/lib/grabfood/guard', () => ({
  requireGrabFoodEnabled: () => state.disabled,
}))
vi.mock('@/lib/grabfood/client', () => ({
  createGrabFoodClient: () => ({
    isMock: state.isMock,
    listOrders: async () => ({ orders: state.grabOrders }),
  }),
}))
vi.mock('@/app/api/integrations/grabfood/webhooks/handlers', () => ({
  importGrabOrder: async (_db: unknown, payload: { orderID: string }, key: string) => {
    state.importCalls.push([payload.orderID, key])
    return state.importResult
  },
  applyGrabStateTransitions: async (_db: unknown, orderId: string, from: string, to: string) => {
    state.applyCalls.push([orderId, from, to])
    return { ok: true, applied: ['preparing', 'ready', 'picked_up', 'delivered'], status: 'delivered', contended: false }
  },
}))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient: () => fakeDb }))

class Query {
  private readonly table: string

  constructor(table: string) {
    this.table = table
  }

  select() {
    return this
  }

  eq() {
    return this
  }

  async maybeSingle() {
    return { data: state.existingChannelOrder, error: null }
  }

  async single() {
    return { data: { status: state.localStatus, display_code: 'MK-900' }, error: null }
  }
}

const fakeDb = { from: (table: string) => new Query(table) }

const { POST } = await import('./route')

const request = (query = '?orderID=001033875413-C8MFGXLBWCDKCE', auth = 'Bearer secret') =>
  new Request(`http://localhost/api/cron/grabfood/backfill${query}`, {
    method: 'POST',
    headers: { authorization: auth },
  }) as Parameters<typeof POST>[0]

beforeEach(() => {
  state.existingChannelOrder = null
  state.localStatus = 'pending'
  state.isMock = false
  state.grabOrders = [
    {
      orderID: '001033875413-C8MFGXLBWCDKCE',
      shortOrderNumber: 'GF-534',
      orderState: 'DELIVERED',
      items: [{ id: 'item-1', quantity: 1, price: 1577 }],
      price: { subtotal: 1577, merchantFundPromo: 0 },
    },
  ]
  state.importResult = { status: 'created', order_id: 'order-1' }
  state.importCalls = []
  state.applyCalls = []
  state.disabled = null
  vi.restoreAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/cron/grabfood/backfill', () => {
  it('rejects a request without the cron secret', async () => {
    const response = await POST(request('?orderID=001033875413-C8MFGXLBWCDKCE', 'Bearer wrong'))
    expect(response.status).toBe(401)
  })

  it('rejects an order ID that is not a Grab order ID', async () => {
    const response = await POST(request('?orderID=../etc/passwd'))
    expect(response.status).toBe(400)
  })

  it('does nothing when the order already exists locally', async () => {
    state.existingChannelOrder = { order_id: 'order-1', orders: { display_code: 'MK-1', status: 'delivered' } }
    const body = await (await POST(request())).json()
    expect(body.status).toBe('already_present')
    expect(state.importCalls).toEqual([])
  })

  it('reports an order Grab does not return', async () => {
    state.grabOrders = []
    const response = await POST(request())
    expect(response.status).toBe(404)
    expect((await response.json()).status).toBe('not_on_grab')
  })

  it('refuses to import an order with no items', async () => {
    state.grabOrders = [{ orderID: '001033875413-C8MFGXLBWCDKCE', orderState: 'DELIVERED', items: [] }]
    const response = await POST(request())
    expect(response.status).toBe(422)
    expect(state.importCalls).toEqual([])
  })

  it('imports through the webhook path and walks the status to Grab state', async () => {
    const body = await (await POST(request())).json()
    expect(state.importCalls).toEqual([
      ['001033875413-C8MFGXLBWCDKCE', 'backfill:001033875413-C8MFGXLBWCDKCE'],
    ])
    expect(state.applyCalls).toEqual([['order-1', 'pending', 'DELIVERED']])
    expect(body).toMatchObject({
      status: 'created',
      order: 'MK-900',
      grab_state: 'DELIVERED',
      local_status: 'delivered',
      total: 1577,
    })
  })

  it('surfaces an import that could not create an order', async () => {
    state.importResult = { status: 'unmapped', detail: 'item-9' }
    const response = await POST(request())
    expect(response.status).toBe(502)
    expect((await response.json()).detail).toBe('item-9')
    expect(state.applyCalls).toEqual([])
  })

  it('honours the kill switch', async () => {
    state.disabled = { error: 'GrabFood is disabled' }
    const body = await (await POST(request())).json()
    expect(body).toMatchObject({ skipped: true, reason: 'GrabFood is disabled' })
    expect(state.importCalls).toEqual([])
  })
})
