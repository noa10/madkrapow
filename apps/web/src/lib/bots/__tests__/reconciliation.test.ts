import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'

const { retrieve, retrieveAccount, finalize, rpc, authorize, deploy, binding, ready } = vi.hoisted(() => ({
  retrieve: vi.fn(), retrieveAccount: vi.fn(), finalize: vi.fn(), rpc: vi.fn(), authorize: vi.fn(),
  deploy: vi.fn(), binding: vi.fn(), ready: vi.fn(),
}))
vi.mock('stripe', () => ({ default: class { checkout = { sessions: { retrieve } }; accounts = { retrieveCurrent: retrieveAccount } } }))
vi.mock('@/lib/services/order-payment', () => ({ finalizePaidOrder: finalize }))
vi.mock('@/lib/bots/telegram-deployment', () => ({
  telegramDeployment: deploy, telegramPickupBinding: binding, telegramRuntimeReady: ready,
  authorizeTelegramWorker: authorize, telegramService: () => ({ rpc }),
}))

import { POST } from '@/app/api/cron/telegram-pickup/reconcile/route'
import { reconcileTelegramPayment, runTelegramPickupReconciliation } from '../reconciliation'

const now = Date.parse('2026-12-14T18:00:00Z')
const old = new Date(now - 3 * 60 * 60_000).toISOString()
const row = (id: string, attach = true) => ({
  order_id: id, bot_session_id: 'bot-s-' + id, status: 'pending', customer_id: 'buyer',
  stripe_session_id: attach ? 'cs_test_' + id : null, total_cents: 1400, created_at: old,
})
const session = (id: string, extra: Partial<Stripe.Checkout.Session> = {}) => ({
  id: 'cs_test_' + id, mode: 'payment', status: 'complete', livemode: false,
  currency: 'myr', amount_total: 1400, payment_status: 'paid', payment_intent: 'pi_' + id,
  metadata: { order_id: id, customer_id: 'buyer', platform: 'telegram', bot_pickup: 'telegram_v1', pilot_binding: 'binding' },
  ...extra,
}) as Stripe.Checkout.Session
const db = { rpc } as never
const workerRequest = new Request('https://staging.invalid/api/cron/telegram-pickup/reconcile', { method: 'POST' })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_synthetic')
  deploy.mockReturnValue({ mode: 'staging', livemode: false, account: 'acct_staging' })
  retrieveAccount.mockResolvedValue({ id: 'acct_staging' })
  binding.mockReturnValue('binding')
  ready.mockResolvedValue(true)
  authorize.mockReturnValue(true)
  finalize.mockResolvedValue({ outcome: 'advanced' })
})

describe('Telegram pickup reconciliation worker', () => {
  it('repairs a missed paid event, releases only safe unpaid cases, and alerts on an ambiguous old checkout', async () => {
    rpc.mockImplementation(async (name: string) => {
      if (name === 'list_telegram_pickup_reconciliation') return {
        data: [row('paid'), row('expired'), row('no-link', false), row('ambiguous'), row('failed')],
        error: null,
      }
      return { data: true, error: null }
    })
    retrieve.mockImplementation(async (id: string) => {
      switch (id) {
        case 'cs_test_paid': return session('paid')
        case 'cs_test_expired': return session('expired', { status: 'expired', payment_status: 'unpaid' })
        case 'cs_test_ambiguous': return session('ambiguous', { payment_status: 'unpaid' })
        case 'cs_test_failed': return session('failed', { payment_status: 'unpaid',
          payment_intent: { id: 'pi_failed', status: 'canceled' } as Stripe.PaymentIntent })
        default: throw Error('unexpected fixture checkout')
      }
    })
    const result = await runTelegramPickupReconciliation(db, now)
    expect(rpc).toHaveBeenCalledWith('list_telegram_pickup_reconciliation', { p_limit: 8, p_binding: 'binding' })
    expect(result).toMatchObject({ inspected: 5, paid: 1, released: 3, pending: 1,
      alerts: [{ orderId: 'ambiguous', reason: 'payment-needs-review' }] })
    expect(finalize).toHaveBeenCalledTimes(1)
    expect(finalize).toHaveBeenCalledWith(db, 'paid', expect.objectContaining({
      stripePayment: { sessionId: 'cs_test_paid', amountTotal: 1400, currency: 'myr' },
    }))
    expect(rpc).toHaveBeenCalledWith('release_bot_pickup', {
      p_session_id: 'bot-s-no-link', p_order_id: 'no-link', p_stripe_id: null,
    })
    expect(rpc).toHaveBeenCalledWith('record_telegram_pickup_issue', {
      p_order_id: 'ambiguous', p_binding: 'binding', p_code: 'payment_needs_review',
    })
    expect(retrieve).toHaveBeenCalledTimes(4)
  })

  it('never acts on a wrong environment or mismatched checkout', async () => {
    rpc.mockImplementation(async (name: string) => ({ data: name === 'list_telegram_pickup_reconciliation' ? [row('one')] : true, error: null }))
    retrieve.mockResolvedValue(session('one', { metadata: { ...session('one').metadata, pilot_binding: 'elsewhere' } }))
    expect(await runTelegramPickupReconciliation(db, now)).toMatchObject({ paid: 0, released: 0,
      alerts: [{ orderId: 'one', reason: 'environment' }] })
    expect(finalize).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalledWith('release_bot_pickup', expect.anything())
  })

  it('alerts on a verified paid order whose cancellation has already committed', async () => {
    await expect(reconcileTelegramPayment(db, { id: 'paid', ...row('paid'), status: 'cancelled' }, session('paid')))
      .rejects.toThrow('paid-order-cancelled')
    expect(finalize).not.toHaveBeenCalled()
  })

  it.each([
    ['not cancelled', { status: 'pending' }, {}, 'checkout.session.expired', 'link-mismatch'],
    ['not past TTL', { created_at: new Date().toISOString() }, {}, 'checkout.session.expired', 'link-mismatch'],
    ['already linked to a different session', { stripe_session_id: 'cs_test_other' }, {}, 'checkout.session.expired', 'link-mismatch'],
    ['paid', {}, { payment_status: 'paid' }, 'checkout.session.expired', 'link-mismatch'],
    ['not expired', {}, { status: 'open' }, 'checkout.session.expired', 'link-mismatch'],
    ['wrong event', {}, {}, 'checkout.session.completed', 'link-mismatch'],
    ['wrong currency', {}, { currency: 'usd' }, 'checkout.session.expired', 'link-mismatch'],
    ['wrong amount', {}, { amount_total: 500 }, 'checkout.session.expired', 'link-mismatch'],
    ['wrong customer', {}, { metadata: { ...session('late').metadata, customer_id: 'other' } }, 'checkout.session.expired', 'link-mismatch'],
    ['wrong binding', {}, { metadata: { ...session('late').metadata, pilot_binding: 'other' } }, 'checkout.session.expired', 'environment'],
  ] as const)('does not acknowledge unlinked expiry: %s', async (_case, orderPatch, paymentPatch, event, reason) => {
    await expect(reconcileTelegramPayment(db,
      { id: 'late', ...row('late', false), status: 'cancelled', ...orderPatch },
      session('late', { status: 'expired', payment_status: 'unpaid', ...paymentPatch }), event))
      .rejects.toThrow(reason)
    expect(finalize).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does not clear the processor issue for a complete but unpaid pending checkout', async () => {
    rpc.mockResolvedValue({ data: [{ ...row('one'), created_at: new Date(now - 300_000).toISOString() }], error: null })
    retrieve.mockResolvedValue(session('one', { payment_status: 'unpaid' }))
    expect(await runTelegramPickupReconciliation(db, now)).toMatchObject({ pending: 1, alerts: [] })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('refuses to start under a different key mode or uninstalled database binding', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_fake')
    await expect(runTelegramPickupReconciliation(db, now)).rejects.toThrow('environment')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_synthetic')
    ready.mockResolvedValue(false)
    await expect(runTelegramPickupReconciliation(db, now)).rejects.toThrow('environment')
    ready.mockResolvedValue(true)
    retrieveAccount.mockResolvedValue({ id: 'acct_wrong' })
    await expect(runTelegramPickupReconciliation(db, now)).rejects.toThrow('environment')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does not inspect the database for an unauthorized worker request', async () => {
    authorize.mockReturnValue(false)
    expect((await POST(workerRequest)).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })
})
