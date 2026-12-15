import Stripe from 'stripe'
import { STRIPE_API_VERSION } from '@/lib/stripe/api-version'
import { STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES } from '@/lib/stripe/payment-methods'
import { getFreshBotSettings, getOperatingHoursForBot } from './settings'
import { eventStamp } from './events'
import { telegramCanStart, telegramDeployment, telegramPickupBinding, telegramRuntimeReady, telegramService } from './telegram-deployment'
import type { BotSession } from './conversation'

interface Reservation {
  order_id: string
  order_number: string
  display_code?: string | null
  customer_id: string
  total_cents: number
  expires_at: number
  stripe_session_id: string | null
}

// Only these messages may reach a chat. Never relay raw driver or provider errors.
class PickupNotice extends Error {}
const unavailable = 'Payment is temporarily unavailable. Please retry in this chat.'
const processing = 'Payment is being checked. Do not pay again. Check your order status shortly.'

async function reserve(session: BotSession, cancel = false) {
  const telegram = telegramDeployment()
  const key = process.env.STRIPE_SECRET_KEY
  const binding = telegramPickupBinding()
  const token = eventStamp().last_event_token
  if (session.platform !== 'telegram' || !token || !telegram || !binding ||
      !key?.startsWith(telegram.livemode ? 'sk_live_' : 'sk_test_') || !await telegramRuntimeReady()) {
    throw new PickupNotice(unavailable)
  }
  const { origin, livemode } = telegram
  const db = telegramService()
  const settings = await getFreshBotSettings()
  const channelEnabled = telegramCanStart(settings)
  if (!channelEnabled && !session.pending_order_id) {
    throw new PickupNotice('Ordering is currently disabled.')
  }
  const hours = getOperatingHoursForBot(settings)
  if (!cancel && !hours.isOpen && !session.pending_order_id) {
    throw new PickupNotice(hours.nextOpenLabel
      ? 'We are closed. We open ' + hours.nextOpenLabel + '.'
      : 'We are closed. Please check our operating hours.')
  }

  const stripe = new Stripe(key, { apiVersion: STRIPE_API_VERSION, timeout: 8000, maxNetworkRetries: 1 })
  if ((await stripe.accounts.retrieveCurrent()).id !== telegram.account) {
    throw new PickupNotice(unavailable)
  }

  // The lock and every order write are inside a single DB transaction.
  // No prices, phone numbers, customer IDs or addresses from an HTTP caller.
  const { data, error } = await db.rpc('reserve_bot_pickup', {
    p_session_id: session.id, p_platform: session.platform, p_user_id: session.platform_user_id,
    p_draft_key: session.draft_key ?? null, p_hours: settings?.operating_hours ?? null,
    p_cancel: cancel, p_token: token,
  })
  if (error || !data) {
    switch (error?.message) {
      case 'bot_item_changed':
        throw new PickupNotice('A price, item or option changed. Please remove and re-add the item before paying.')
      case 'bot_pickup_disabled':
        throw new PickupNotice('Pickup is not available right now.')
      case 'bot_contact_invalid':
        throw new PickupNotice('Please enter your name and a valid Malaysian mobile number.')
      case 'bot_session_changed':
        throw new PickupNotice('This confirmation is no longer current. Please check your cart.')
      default: throw new PickupNotice(unavailable)
    }
  }
  const order = data as Reservation
  // After closing, recover only a previously issued link, never create one.
  if (!cancel && !channelEnabled && (!order.stripe_session_id || order.order_id !== session.pending_order_id)) {
    throw new PickupNotice('Ordering is paused. Cancel this unpaid checkout or try again when ordering reopens.')
  }
  if (!cancel && !hours.isOpen && (!order.stripe_session_id || order.order_id !== session.pending_order_id)) {
    throw new PickupNotice('We are closed. Cancel this unpaid checkout or retry during opening hours.')
  }
  return { order, stripe, origin, db, session, livemode, binding }
}

type Context = Awaited<ReturnType<typeof reserve>>

function assertMatches({ order, livemode, binding }: Context, payment: Stripe.Checkout.Session) {
  if (payment.livemode !== livemode || payment.mode !== 'payment' || payment.metadata?.bot_pickup !== 'telegram_v1' ||
      payment.metadata?.pilot_binding !== binding || payment.metadata?.platform !== 'telegram' ||
      payment.metadata?.customer_id !== order.customer_id || !payment.id || payment.metadata?.order_id !== order.order_id ||
      payment.currency !== 'myr' || payment.amount_total !== order.total_cents ||
      (order.stripe_session_id && payment.id !== order.stripe_session_id)) {
    throw new PickupNotice(processing)
  }
}

async function release({ db, order, session }: Context): Promise<BotSession> {
  // Only on a confirmed expiry (or before a link has ever been attached).
  // A concurrent successful payment wins: never cancel a non-pending order.
  const { data, error } = await db.rpc('release_bot_pickup', {
    p_session_id: session.id, p_order_id: order.order_id, p_stripe_id: order.stripe_session_id,
  })
  if (error || !data) throw new PickupNotice(processing)
  return data as BotSession
}

async function getLink(context: Context) {
  const { order, origin, stripe, session, db, binding } = context
  const expired = 'The payment link expired. Your cart is saved. Please review it before paying again.'
  // Stripe requires at least 30 minutes for a *new* Checkout Session. Once
  // inside that limit, release an unlinked reservation rather than minting a
  // second attempt. A link is never exposed before attach_bot_pickup commits.
  if (!order.stripe_session_id && order.expires_at <= Date.now() / 1000 + 1805) {
    await release(context)
    throw new PickupNotice(expired)
  }

  // Stripe compares request bodies on idempotent retries. All mutable inputs
  // (including the deadline) come from the original, frozen DB order.
  const payment = order.stripe_session_id
    ? await stripe.checkout.sessions.retrieve(order.stripe_session_id)
    : await stripe.checkout.sessions.create({
      allowed_payment_method_types: STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES,
      mode: 'payment',
      expires_at: order.expires_at,
      line_items: [{
        price_data: {
          currency: 'myr', unit_amount: order.total_cents,
          product_data: { name: 'Mad Krapow pickup ' + (order.display_code || order.order_number) },
        },
        quantity: 1,
      }],
      success_url: origin + '/bot-payment/success',
      cancel_url: origin + '/bot-payment/back',
      metadata: {
        order_id: order.order_id, customer_id: order.customer_id, platform: session.platform,
        bot_pickup: 'telegram_v1',
        pilot_binding: binding,
      },
    }, { idempotencyKey: 'bot-pickup:' + order.order_id })
  assertMatches(context, payment)
  if (payment.status === 'expired' && payment.payment_status === 'unpaid') {
    await release(context)
    throw new PickupNotice(expired)
  }
  if (payment.status !== 'open' || payment.payment_status !== 'unpaid' || !payment.url) {
    throw new PickupNotice(processing)
  }

  // Also re-check ownership on resume, after the network round trip.
  const { data: attached, error } = await db.rpc('attach_bot_pickup', {
    p_session_id: session.id, p_order_id: order.order_id, p_stripe_id: payment.id,
  })
  if (error || attached !== true) throw new PickupNotice(unavailable)
  return { orderId: order.order_id, orderNumber: order.display_code || order.order_number,
    displayCode: order.display_code ?? null, checkoutUrl: payment.url }
}

export async function checkoutPickup(session: BotSession) {
  try {
    return await getLink(await reserve(session))
  } catch (error) {
    if (error instanceof PickupNotice) throw error
    throw new PickupNotice(unavailable)
  }
}

export async function cancelPickup(session: BotSession): Promise<BotSession> {
  try {
    const context = await reserve(session, true)
    const { order, stripe } = context
    if (order.stripe_session_id) {
      let payment = await stripe.checkout.sessions.retrieve(order.stripe_session_id)
      assertMatches(context, payment)
      if (payment.status === 'open' && payment.payment_status === 'unpaid') {
        payment = await stripe.checkout.sessions.expire(order.stripe_session_id)
        assertMatches(context, payment)
      }
      if (payment.status !== 'expired' || payment.payment_status !== 'unpaid') throw new PickupNotice(processing)
    }
    return await release(context)
  } catch (error) {
    if (error instanceof PickupNotice) throw error
    throw new PickupNotice('Cancellation could not be confirmed. Please check your order before retrying.')
  }
}
