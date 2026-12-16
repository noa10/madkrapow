import { beforeEach, describe, expect, it, vi } from 'vitest'

const { verify, finalize, createClient, deploy, binding, ready } = vi.hoisted(() => ({
  verify: vi.fn(),
  finalize: vi.fn(),
  createClient: vi.fn(), deploy: vi.fn(), binding: vi.fn(), ready: vi.fn(),
}))

vi.mock('@/lib/bots/telegram-deployment', () => ({
  telegramDeployment: deploy, telegramPickupBinding: binding, telegramRuntimeReady: ready,
}))

vi.mock('@/lib/stripe/client', () => ({
  createStripeClient: () => ({ verifyWebhookSignature: verify }),
}))
vi.mock('@/lib/services/order-payment', () => ({ finalizePaidOrder: finalize }))
vi.mock('@supabase/ssr', () => ({ createServerClient: createClient }))

import { POST } from '../route'

const session = {
  id: 'cs_1',
  metadata: { order_id: 'order-1' },
  payment_intent: 'pi_1',
  payment_status: 'paid',
  amount_total: 1250,
  currency: 'myr',
}
const order = { id: 'order-1', status: 'pending', total_cents: 1250, stripe_session_id: 'cs_1' }

type OrderRow = Omit<typeof order, 'stripe_session_id'> & { stripe_session_id: string | null }

function database(row: OrderRow | null, concurrentRow?: OrderRow) {
  let current = row
  const update = vi.fn((patch: Partial<OrderRow>) => {
    if (concurrentRow) current = concurrentRow
    const conditions: Array<[keyof OrderRow, unknown]> = []
    const execute = async () => {
      const matches = current !== null && conditions.every(([key, value]) => current?.[key] === value)
      if (matches && current) current = { ...current, ...patch }
      return { data: matches ? [{ id: current?.id }] : [], error: null }
    }
    const query = {
      eq(key: keyof OrderRow, value: unknown) { conditions.push([key, value]); return query },
      select: execute,
      then(resolve: (value: Awaited<ReturnType<typeof execute>>) => unknown) { return execute().then(resolve) },
    }
    return query
  })
  return {
    update,
    rpc: vi.fn(async (name: string) => {
      if (name === 'release_bot_pickup' && current?.status === 'pending') {
        current = { ...current, status: 'cancelled' }
        return { data: { id: 'session-1' }, error: null }
      }
      if (name === 'clear_telegram_pickup_processor_issue') return { data: null, error: null }
      if (name === 'record_telegram_pickup_issue') return { data: true, error: null }
      return { data: null, error: { message: 'fixture RPC error' } }
    }),
    getRow: () => current,
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: row, error: null }) }) }),
      update,
    }),
  }
}

function event(type: string, overrides: Record<string, unknown> = {}) {
  verify.mockReturnValue({ id: 'evt_1', livemode: false, type, data: { object: { ...session, ...overrides } } })
}

function request() {
  return new Request('http://localhost/api/webhooks/stripe', {
    method: 'POST', headers: { 'stripe-signature': 'signature' }, body: '{}',
  }) as never
}

beforeEach(() => {
  vi.clearAllMocks()
  deploy.mockReturnValue(null)
  binding.mockReturnValue('test-binding')
  ready.mockResolvedValue(true)
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'test-webhook-secret')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-key')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test')
  createClient.mockReturnValue(database(order))
  finalize.mockResolvedValue({ outcome: 'advanced' })
  event('checkout.session.completed')
})

describe('Stripe webhook payment binding', () => {
  it.each(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])(
    'finalizes a matched paid %s session', async type => {
      event(type)
      const response = await POST(request())
      expect(response.status).toBe(200)
      expect(finalize).toHaveBeenCalledWith(expect.anything(), 'order-1', {
        paymentPatch: { stripe_payment_intent_id: 'pi_1' }, logLabel: 'Webhook',
        stripePayment: { sessionId: 'cs_1', amountTotal: 1250, currency: 'myr' },
      })
    },
  )

  it.each([
    ['different session', { id: 'cs_other' }],
    ['underpayment', { amount_total: 100 }],
    ['missing amount', { amount_total: null }],
    ['wrong currency', { currency: 'usd' }],
    ['missing currency', { currency: null }],
  ])('does not finalize a paid session with %s', async (_description, overrides) => {
    event('checkout.session.completed', overrides)
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('retries an unpersisted session instead of accepting it', async () => {
    createClient.mockReturnValue(database({ ...order, stripe_session_id: null }))
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(finalize).not.toHaveBeenCalled()

    // A retry succeeds after the checkout writer persists the session.
    createClient.mockReturnValue(database(order))
    const retry = await POST(request())
    expect(retry.status).toBe(200)
    expect(finalize).toHaveBeenCalledTimes(1)
  })

  it('rejects an unmatched paid event even when the order is already preparing', async () => {
    createClient.mockReturnValue(database({ ...order, status: 'preparing' }))
    event('checkout.session.completed', { id: 'cs_other' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('rejects a wrong amount even when the order is already preparing', async () => {
    createClient.mockReturnValue(database({ ...order, status: 'preparing' }))
    event('checkout.session.completed', { amount_total: 100 })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('acknowledges a replay of a matched paid session', async () => {
    createClient.mockReturnValue(database({ ...order, status: 'preparing' }))
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('reports reconciliation when the order is cancelled during finalization', async () => {
    finalize.mockResolvedValue({ outcome: 'already_processed', status: 'cancelled' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
  })

  it('retries when payment binding changes during finalization', async () => {
    finalize.mockResolvedValue({ outcome: 'failed', error: 'Stripe payment no longer matches order' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
  })

  it('does not silently accept a payment for a cancelled order', async () => {
    createClient.mockReturnValue(database({ ...order, status: 'cancelled' }))
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('does not cancel an order for a different failed session', async () => {
    const db = database(order)
    createClient.mockReturnValue(db)
    event('checkout.session.async_payment_failed', { id: 'cs_other', payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(db.update).not.toHaveBeenCalled()
  })

  it('cancels an order for its matched failed session', async () => {
    const db = database(order)
    createClient.mockReturnValue(db)
    event('checkout.session.async_payment_failed', { payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(db.update).toHaveBeenCalledWith({ status: 'cancelled' })
    expect(finalize).not.toHaveBeenCalled()
  })

  it.each([
    ['finalized', { ...order, status: 'preparing' }],
    ['replacement session', { ...order, stripe_session_id: 'cs_new' }],
    ['changed total', { ...order, total_cents: 2500 }],
  ])('does not cancel an order %s during async failure processing', async (_description, changedOrder) => {
    const db = database(order, changedOrder)
    createClient.mockReturnValue(db)
    event('checkout.session.async_payment_failed', { payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(db.getRow()).toEqual(changedOrder)
  })

  it.each(['paid', 'accepted'])('does not cancel an already %s order on async failure', async status => {
    const db = database({ ...order, status })
    createClient.mockReturnValue(db)
    event('checkout.session.async_payment_failed', { payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(db.getRow()?.status).toBe(status)
  })

  it('defers a matched unpaid completed session', async () => {
    event('checkout.session.completed', { payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('rejects an async success without paid status', async () => {
    event('checkout.session.async_payment_succeeded', { payment_status: 'unpaid' })
    const response = await POST(request())
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(finalize).not.toHaveBeenCalled()
  })
})

describe('Telegram payment expiry', () => {
  it('closes an expired, unpaid, matching pickup attempt without finalising payment', async () => {
    const row = { ...order, bot_session_id: 'session-1', source: 'telegram', delivery_type: 'self_pickup', payment_method: 'stripe' }
    const db = database(row)
    deploy.mockReturnValue({ mode: 'staging', livemode: false })
    createClient.mockReturnValue(db)
    event('checkout.session.expired', { status: 'expired', mode: 'payment', livemode: false, payment_status: 'unpaid',
      metadata: { ...session.metadata, bot_pickup: 'telegram_v1', platform: 'telegram', pilot_binding: 'test-binding' } })
    expect((await POST(request())).status).toBe(200)
    expect(db.getRow()?.status).toBe('cancelled')
    expect(finalize).not.toHaveBeenCalled()
  })

  it('ignores expiry of unrelated checkout sessions', async () => {
    event('checkout.session.expired', { payment_status: 'unpaid' })
    expect((await POST(request())).status).toBe(200)
    expect(createClient).not.toHaveBeenCalled()
  })
})

describe('hosted Telegram payment reconciliation', () => {
  const pickup = { ...order, bot_session_id: 'session-1', source: 'telegram', delivery_type: 'self_pickup',
    payment_method: 'stripe', customer_id: 'telegram-customer' }
  const payment = { mode: 'payment', status: 'complete', livemode: false, metadata: {
    order_id: order.id, customer_id: 'telegram-customer', platform: 'telegram',
    bot_pickup: 'telegram_v1', pilot_binding: 'test-binding',
  } }
  beforeEach(() => {
    deploy.mockReturnValue({ mode: 'staging', livemode: false })
    createClient.mockReturnValue(database(pickup))
  })

  it('clears only transient processor issues when release may have raced another handler', async () => {
    const db = database(pickup)
    createClient.mockReturnValue(db)
    event('checkout.session.expired', { ...payment, status: 'expired', payment_status: 'unpaid' })
    expect((await POST(request())).status).toBe(200)
    expect(db.rpc).toHaveBeenCalledWith('clear_telegram_pickup_processor_issue', {
      p_order_id: order.id, p_binding: 'test-binding',
    })
    expect(db.rpc).not.toHaveBeenCalledWith('record_telegram_pickup_issue', expect.anything())
  })

  it('keeps unresolved payment warnings on duplicate expiry', async () => {
    const db = database({ ...pickup, status: 'cancelled' })
    createClient.mockReturnValue(db)
    event('checkout.session.expired', { ...payment, status: 'expired', payment_status: 'unpaid' })
    expect((await POST(request())).status).toBe(200)
    expect(db.rpc).not.toHaveBeenCalled()
  })

  it('omits signature exception details from logs', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      verify.mockImplementationOnce(() => { throw new Error('private payload') })
      expect((await POST(request())).status).toBe(400)
      expect(log).toHaveBeenCalledWith('[Webhook] Invalid signature')
    } finally {
      log.mockRestore()
    }
  })

  it('settles a matching signed paid event and ignores repeat after preparation', async () => {
    event('checkout.session.completed', payment)
    expect((await POST(request())).status).toBe(200)
    expect(finalize).toHaveBeenCalledTimes(1)
    createClient.mockReturnValue(database({ ...pickup, status: 'preparing' }))
    expect((await POST(request())).status).toBe(200)
    expect(finalize).toHaveBeenCalledTimes(1)
  })

  it.each([
    { livemode: true }, { currency: 'usd' }, { amount_total: 1 }, { id: 'wrong-session' },
    { metadata: { ...payment.metadata, pilot_binding: 'wrong-binding' } },
    { metadata: { ...payment.metadata, customer_id: 'wrong-customer' } },
    { payment_intent: null },
  ])('refuses an unbound or incomplete payment: %j', async override => {
    event('checkout.session.completed', { ...payment, ...override })
    expect((await POST(request())).status).toBe(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('does not finalize when the installed database binding is not ready', async () => {
    ready.mockResolvedValue(false)
    event('checkout.session.completed', payment)
    expect((await POST(request())).status).toBe(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('refuses signed Stripe Connect events on the dedicated account endpoint', async () => {
    event('checkout.session.completed', payment)
    verify.mockReturnValue({ ...verify(), account: 'acct_wrong' })
    expect((await POST(request())).status).toBe(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it.each([
    { payment_status: 'paid' },
    { metadata: { ...payment.metadata, pilot_binding: 'wrong-binding' } },
  ])('refuses conflicting signed expiry of a cancelled, unlinked order: %j', async override => {
    const cancelled = { ...pickup, status: 'cancelled', stripe_session_id: null,
      created_at: new Date(Date.now() - 35 * 60_000).toISOString() }
    const db = database(cancelled)
    createClient.mockReturnValue(db)
    event('checkout.session.expired', { ...payment, status: 'expired', payment_status: 'unpaid', ...override })
    expect((await POST(request())).status).toBe(500)
    expect(db.getRow()).toEqual(cancelled)
    expect(db.rpc).not.toHaveBeenCalledWith('release_bot_pickup', expect.anything())
    expect(finalize).not.toHaveBeenCalled()
  })

  it('defers delayed payment and releases only after its signed failure', async () => {
    const db = database(pickup)
    createClient.mockReturnValue(db)
    event('checkout.session.completed', { ...payment, payment_status: 'unpaid' })
    expect((await POST(request())).status).toBe(200)
    expect(db.getRow()?.status).toBe('pending')
    event('checkout.session.async_payment_failed', { ...payment, payment_status: 'unpaid' })
    expect((await POST(request())).status).toBe(200)
    expect(db.getRow()?.status).toBe('cancelled')
    expect(finalize).not.toHaveBeenCalled()
  })
})
