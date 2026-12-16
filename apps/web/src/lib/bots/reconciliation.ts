import Stripe from 'stripe'
import type { createServerClient } from '@supabase/ssr'
import { STRIPE_API_VERSION } from '@/lib/stripe/api-version'
import { finalizePaidOrder } from '@/lib/services/order-payment'
import { telegramDeployment, telegramPickupBinding, telegramRuntimeReady } from './telegram-deployment'

type Database = ReturnType<typeof createServerClient>
type Deployment = NonNullable<ReturnType<typeof telegramDeployment>>
export type TelegramPickup = {
  id: string
  bot_session_id: string
  customer_id?: string | null
  status: string
  stripe_session_id: string | null
  total_cents: number
  created_at?: string
}
type Candidate = Omit<TelegramPickup, 'id' | 'created_at'> & { order_id: string; created_at: string }
type Reason = 'environment' | 'link-mismatch' | 'paid-order-cancelled' | 'payment-incomplete' |
  'missing-payment-intent' | 'payment-finalization' | 'release-conflict' | 'processor-unavailable' |
  'payment-needs-review'
export type ReconciliationOutcome = 'paid' | 'released' | 'pending' | 'duplicate'

export class TelegramReconciliationWarning extends Error {
  constructor(readonly reason: Reason) {
    super(reason)
    this.name = 'TelegramReconciliationWarning'
  }
}

const UNLINKED_RESERVATION_TTL_MS = 30 * 60_000
const PENDING_REVIEW_AGE_MS = 2 * 60 * 60_000
const completedOrder = (status: string) => ['preparing', 'ready', 'picked_up', 'delivered'].includes(status)
function intentFrom(payment: Stripe.Checkout.Session) {
  return typeof payment.payment_intent === 'string' ? payment.payment_intent : payment.payment_intent?.id
}

function assertTelegramPickupPayment(deploy: Deployment, order: TelegramPickup, payment: Stripe.Checkout.Session) {
  const meta = payment.metadata
  const binding = telegramPickupBinding()
  if (payment.livemode !== deploy.livemode || !binding ||
      meta?.bot_pickup !== 'telegram_v1' || meta.pilot_binding !== binding) {
    throw new TelegramReconciliationWarning('environment')
  }
  if (!order.bot_session_id || !payment.id ||
      !Number.isSafeInteger(payment.amount_total) || order.total_cents !== payment.amount_total ||
      payment.currency !== 'myr' || payment.mode !== 'payment' || meta?.platform !== 'telegram' ||
      meta?.order_id !== order.id || (order.customer_id && meta?.customer_id !== order.customer_id)) {
    throw new TelegramReconciliationWarning('link-mismatch')
  }
}

export async function releaseTelegramPickup(db: Database, order: TelegramPickup): Promise<void> {
  const { data, error } = await db.rpc('release_bot_pickup', {
    p_session_id: order.bot_session_id,
    p_order_id: order.id,
    p_stripe_id: order.stripe_session_id,
  })
  if (error || !data) throw new TelegramReconciliationWarning('release-conflict')
}

export async function reconcileTelegramPayment(
  db: Database,
  order: TelegramPickup,
  payment: Stripe.Checkout.Session,
  eventType?: string,
): Promise<ReconciliationOutcome> {
  const deploy = telegramDeployment()
  if (!deploy) throw new TelegramReconciliationWarning('environment')
  assertTelegramPickupPayment(deploy, order, payment)

  // A checkout created before local reservation cleanup can expire later.
  // Its URL was never returned. A verified terminal unpaid event needs no write.
  if (order.stripe_session_id === null && order.status === 'cancelled' && order.customer_id &&
      eventType === 'checkout.session.expired' && payment.status === 'expired' &&
      payment.payment_status === 'unpaid' && order.created_at &&
      Date.now() - Date.parse(order.created_at) >= UNLINKED_RESERVATION_TTL_MS) {
    return 'duplicate'
  }
  if (order.stripe_session_id !== payment.id) throw new TelegramReconciliationWarning('link-mismatch')

  if (payment.payment_status === 'paid') {
    if (order.status === 'cancelled') throw new TelegramReconciliationWarning('paid-order-cancelled')
    if (payment.status !== 'complete' ||
        eventType === 'checkout.session.async_payment_failed' || eventType === 'checkout.session.expired') {
      throw new TelegramReconciliationWarning('payment-incomplete')
    }
    // The pickup trigger writes the matching ledger row in the same transaction.
    if (completedOrder(order.status)) return 'duplicate'
    const paymentIntentId = intentFrom(payment)
    if (!paymentIntentId?.startsWith('pi_')) throw new TelegramReconciliationWarning('missing-payment-intent')
    const result = await finalizePaidOrder(db, order.id, {
      paymentPatch: { stripe_payment_intent_id: paymentIntentId },
      stripePayment: { sessionId: payment.id, amountTotal: order.total_cents, currency: 'myr' },
      logLabel: 'Telegram pickup payment',
    })
    if (result.outcome === 'advanced') return 'paid'
    if (result.outcome === 'already_processed' && completedOrder(result.status)) return 'duplicate'
    if (result.outcome === 'already_processed' && result.status === 'cancelled') {
      throw new TelegramReconciliationWarning('paid-order-cancelled')
    }
    throw new TelegramReconciliationWarning('payment-finalization')
  }

  if (eventType === 'checkout.session.async_payment_succeeded') {
    throw new TelegramReconciliationWarning('payment-incomplete')
  }
  if (order.status === 'cancelled' || completedOrder(order.status)) return 'duplicate'
  if (payment.payment_status !== 'unpaid') throw new TelegramReconciliationWarning('payment-incomplete')
  const terminalFailure = payment.status === 'complete' &&
    (eventType === 'checkout.session.async_payment_failed' ||
      (typeof payment.payment_intent === 'object' && payment.payment_intent?.status === 'canceled'))
  if (payment.status === 'expired' || terminalFailure) {
    await releaseTelegramPickup(db, order)
    return 'released'
  }
  if (eventType === 'checkout.session.expired' || eventType === 'checkout.session.async_payment_failed') {
    throw new TelegramReconciliationWarning('payment-incomplete')
  }
  return 'pending'
}

export async function recordTelegramPickupIssue(db: Database, orderId: string, reason: Reason) {
  const binding = telegramPickupBinding()
  if (!binding) return
  try {
    const { data, error } = await db.rpc('record_telegram_pickup_issue', {
      p_order_id: orderId, p_binding: binding, p_code: reason.replaceAll('-', '_'),
    })
    if (error || data !== true) console.warn('[Telegram pickup reconciliation] Issue not recorded', { orderId })
  } catch {
    console.warn('[Telegram pickup reconciliation] Issue not recorded', { orderId })
  }
}

export async function clearRecoveredProcessorIssue(db: Database, orderId: string, binding = telegramPickupBinding()) {
  if (!binding) return
  try {
    const { error } = await db.rpc('clear_telegram_pickup_processor_issue', {
      p_order_id: orderId, p_binding: binding,
    })
    if (error) console.warn('[Telegram pickup reconciliation] Processor issue not cleared', { orderId })
  } catch {
    console.warn('[Telegram pickup reconciliation] Processor issue not cleared', { orderId })
  }
}

export async function runTelegramPickupReconciliation(db: Database, now = Date.now()) {
  const deploy = telegramDeployment()
  const binding = telegramPickupBinding()
  const key = process.env.STRIPE_SECRET_KEY
  if (!deploy || !binding || !await telegramRuntimeReady() ||
      !key?.startsWith(deploy.livemode ? 'sk_live_' : 'sk_test_')) {
    throw new TelegramReconciliationWarning('environment')
  }
  const stripe = new Stripe(key, { apiVersion: STRIPE_API_VERSION, timeout: 5_000, maxNetworkRetries: 0 })
  if ((await stripe.accounts.retrieveCurrent()).id !== deploy.account) {
    throw new TelegramReconciliationWarning('environment')
  }
  // Small, timed batches keep a slow Stripe call from pinning the worker.
  const limit = 8
  const { data, error } = await db.rpc('list_telegram_pickup_reconciliation', { p_limit: limit, p_binding: binding })
  if (error || !Array.isArray(data)) throw new TelegramReconciliationWarning('processor-unavailable')
  const candidates = (data as Candidate[]).slice(0, limit)
  const result = { inspected: candidates.length, paid: 0, released: 0, pending: 0, duplicate: 0,
    alerts: [] as Array<{ orderId: string; reason: Reason }> }

  // Parallel reads in two small groups (max four in flight). Races with the
  // signed webhook are handled by the same conditional finalization/release.
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(candidates.slice(i, i + 4).map(async ({ order_id, created_at, ...row }) => {
      const order: TelegramPickup = { ...row, id: order_id }
      const age = now - Date.parse(created_at)
      try {
        if (!order.stripe_session_id) {
          // A link cannot reach the user until attach_bot_pickup succeeds. Its
          // sibling release RPC only succeeds while the Stripe ID is still NULL.
          if (!Number.isFinite(age) || age < UNLINKED_RESERVATION_TTL_MS) { result.pending++; return }
          await releaseTelegramPickup(db, order)
          result.released++
          await clearRecoveredProcessorIssue(db, order.id, binding)
          return
        }
        const payment = await stripe.checkout.sessions.retrieve(order.stripe_session_id, { expand: ['payment_intent'] })
        const outcome = await reconcileTelegramPayment(db, order, payment)
        result[outcome]++
        if (outcome === 'pending' && age > PENDING_REVIEW_AGE_MS) {
          result.alerts.push({ orderId: order.id, reason: 'payment-needs-review' })
          await recordTelegramPickupIssue(db, order.id, 'payment-needs-review')
        } else if (outcome === 'paid' || outcome === 'released') {
          await clearRecoveredProcessorIssue(db, order.id, binding)
        } else if (outcome === 'pending' && age >= 0 && age < PENDING_REVIEW_AGE_MS &&
            payment.status === 'open' && payment.payment_status === 'unpaid') {
          await clearRecoveredProcessorIssue(db, order.id, binding)
        }
      } catch (error) {
        const reason = error instanceof TelegramReconciliationWarning ? error.reason : 'processor-unavailable'
        result.alerts.push({ orderId: order.id, reason })
        await recordTelegramPickupIssue(db, order.id, reason)
      }
    }))
  }
  result.alerts.sort((a, b) => a.orderId.localeCompare(b.orderId))
  return result
}
