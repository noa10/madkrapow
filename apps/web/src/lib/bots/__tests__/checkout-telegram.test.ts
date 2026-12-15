import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotSession } from '../conversation'

const f = vi.hoisted(() => ({
  authorizeNew: vi.fn(), runtimeReady: vi.fn(), account: vi.fn(), rpc: vi.fn(),
  create: vi.fn(), retrieve: vi.fn(), expire: vi.fn(), config: vi.fn(),
}))
vi.mock('stripe', () => ({ default: class {
  accounts = { retrieveCurrent: f.account }
  checkout = { sessions: { create: f.create, retrieve: f.retrieve, expire: f.expire } }
} }))
vi.mock('../telegram-deployment', () => ({
  telegramDeployment: f.config, telegramCanStart: f.authorizeNew,
  telegramPickupBinding: () => 'fixture-binding', telegramRuntimeReady: f.runtimeReady,
  telegramService: () => ({ rpc: f.rpc }),
}))
vi.mock('../events', () => ({ eventStamp: () => ({ last_event_token: 'fixture-lease' }) }))
vi.mock('../settings', () => ({
  getFreshBotSettings: async () => ({ operating_hours: {} }),
  getOperatingHoursForBot: () => ({ isOpen: true }),
  isBotEnabled: () => true,
}))
import { checkoutPickup, cancelPickup } from '../checkout'

const session = { id: 'fixture-session', platform: 'telegram', platform_user_id: '100', draft_key: 'keep' } as BotSession
const newOrder = {
  order_id: 'fixture-order', order_number: 'TMP-REFERENCE', display_code: 'MK-123',
  total_cents: 1400, customer_id: 'fixture-customer', stripe_session_id: null,
}
const payment = {
  id: 'cs_test_attach', mode: 'payment', livemode: false, status: 'open', payment_status: 'unpaid',
  amount_total: 1400, currency: 'myr', url: 'https://checkout.stripe.com/c/pay/cs_test_fixture',
  metadata: {
    order_id: newOrder.order_id, customer_id: newOrder.customer_id, platform: 'telegram',
    bot_pickup: 'telegram_v1', pilot_binding: 'fixture-binding',
  },
}
const waiting = { ...session, pending_order_id: newOrder.order_id }
let reserved: Omit<typeof newOrder, 'stripe_session_id'> & { expires_at: number; stripe_session_id: string | null }

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_synthetic')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.fixture.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fake-service-role')
  f.config.mockReturnValue({
    mode: 'staging', origin: 'https://stage.fixture.invalid', livemode: false, account: 'acct_stage',
  })
  f.runtimeReady.mockResolvedValue(true)
  f.authorizeNew.mockReturnValue(true)
  f.account.mockResolvedValue({ id: 'acct_stage' })
  reserved = { ...newOrder, expires_at: Math.floor(Date.now() / 1000) + 3600 }
  f.rpc.mockImplementation(async name => ({
    data: name === 'reserve_bot_pickup' ? reserved : name === 'release_bot_pickup' ? { ...session, cart_json: ['fixture'] } : true,
    error: null,
  }))
  f.create.mockResolvedValue(payment)
  f.retrieve.mockResolvedValue(payment)
  f.expire.mockResolvedValue({ ...payment, status: 'expired' })
})

describe('hosted Telegram checkout links', () => {
  it('creates a bound Stripe session and exposes the canonical display code only after attachment', async () => {
    expect(await checkoutPickup(session)).toMatchObject({
      orderId: newOrder.order_id, orderNumber: 'MK-123', displayCode: 'MK-123', checkoutUrl: payment.url,
    })
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'payment', metadata: payment.metadata, success_url: 'https://stage.fixture.invalid/bot-payment/success',
    }), { idempotencyKey: 'bot-pickup:' + newOrder.order_id })
    expect(f.rpc).toHaveBeenLastCalledWith('attach_bot_pickup', {
      p_session_id: session.id, p_order_id: newOrder.order_id, p_stripe_id: payment.id,
    })
  })

  it('refuses new payment when Stripe key is on another account or database pairing is wrong', async () => {
    f.account.mockResolvedValue({ id: 'acct_wrong' })
    await expect(checkoutPickup(session)).rejects.toThrow(/temporarily unavailable/)
    expect(f.rpc).not.toHaveBeenCalled()
    f.runtimeReady.mockResolvedValue(false)
    await expect(checkoutPickup(session)).rejects.toThrow(/temporarily unavailable/)
    expect(f.create).not.toHaveBeenCalled()
  })

  it('continues retrieval and expiry of an issued payment when ordering is paused', async () => {
    f.authorizeNew.mockReturnValue(false)
    reserved = { ...reserved, stripe_session_id: payment.id }
    expect(await checkoutPickup(waiting)).toMatchObject({ checkoutUrl: payment.url })
    expect(f.create).not.toHaveBeenCalled()
    expect(await cancelPickup(waiting)).toMatchObject({ cart_json: ['fixture'] })
    expect(f.expire).toHaveBeenCalledWith(payment.id)
  })

  it('never issues a link while paused even if an unattached reservation exists', async () => {
    f.authorizeNew.mockReturnValue(false)
    await expect(checkoutPickup(session)).rejects.toThrow(/currently disabled/)
    expect(f.rpc).not.toHaveBeenCalled()
    await expect(checkoutPickup(waiting)).rejects.toThrow(/paused/)
    expect(f.create).not.toHaveBeenCalled()
    expect(f.retrieve).not.toHaveBeenCalled()
  })
})
