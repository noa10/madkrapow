import { env } from '@/lib/validators/env'
import { formatMoney } from '@/lib/orders/money'
import { renderBrandedEmail, type EmailDetail, type EmailTone } from './email-layout'

type ServiceClient = ReturnType<typeof import('@supabase/ssr').createServerClient>

const RESEND_API_URL = 'https://api.resend.com/emails'
const EMAIL_TIMEOUT_MS = 5_000

export interface EmailPayload {
  to: string
  subject: string
  html: string
  text?: string
}

/**
 * Send an email via Resend API.
 */
export async function sendEmail({ to, subject, html, text }: EmailPayload): Promise<boolean> {
  const apiKey = env.RESEND_API_KEY
  if (!apiKey) {
    console.warn('[Email] RESEND_API_KEY not configured, skipping email')
    return false
  }

  try {
    const res = await fetch(RESEND_API_URL, {
      method: 'POST',
      // Never let a stalled email provider delay payment finalisation or a
      // delivery webhook past the gateway's timeout.
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'Mad Krapow <orders@madkrapow.com>',
        to,
        subject,
        html,
        ...(text ? { text } : {}),
      }),
    })

    if (!res.ok) {
      const error = await res.text()
      console.error('[Email] Resend API error:', error)
      return false
    }

    return true
  } catch (error) {
    console.error('[Email] Failed to send:', error)
    return false
  }
}

function baseUrl(): string {
  return env.NEXT_PUBLIC_URL || 'https://madkrapow.com'
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return email.includes('@') ? email : null
}

interface OrderLike {
  id: string
  order_number?: string | null
  customer_id?: string | null
  customer_email?: string | null
  total_cents?: number | null
  delivery_type?: string | null
  driver_name?: string | null
  driver_plate_number?: string | null
}

/**
 * Find the address a customer email should go to.
 *
 * `orders.customer_email` is the snapshot written at checkout and is the
 * source of truth: it survives a later login-email change and does not depend
 * on the customer row being readable. Orders created before the snapshot
 * column existed fall back to the linked auth user through the service-role
 * client.
 */
async function resolveOrderEmail(
  supabase: ServiceClient,
  order: OrderLike,
): Promise<string | null> {
  const snapshot = normalizeEmail(order.customer_email)
  if (snapshot) return snapshot

  if (!order.customer_id) return null

  const { data: customer, error: customerError } = await supabase
    .from('customers')
    .select('auth_user_id')
    .eq('id', order.customer_id)
    .single()

  if (customerError || !customer?.auth_user_id) return null

  try {
    const { data, error } = await supabase.auth.admin.getUserById(customer.auth_user_id)
    if (error) return null
    return normalizeEmail(data.user?.email)
  } catch {
    return null
  }
}

function orderNumberFor(order: OrderLike): string {
  return order.order_number || order.id.slice(0, 8)
}

interface ShippingEmail {
  subject: (orderNumber: string) => string
  heading: string
  eyebrow: string
  intro: string
  tone: EmailTone
  details?: (order: OrderLike) => EmailDetail[]
}

const SHIPPING_EMAILS: Record<string, ShippingEmail> = {
  driver_assigned: {
    eyebrow: 'Delivery update',
    heading: 'Your rider is on the way',
    intro: 'A driver has been assigned and is heading to the kitchen to collect your order.',
    tone: 'crimson',
    subject: orderNumber => `Your Mad Krapow order #${orderNumber} is on the way`,
    details: order => [
      { label: 'Driver', value: order.driver_name || 'Assigned' },
      { label: 'Plate', value: order.driver_plate_number || 'N/A' },
    ],
  },
  in_transit: {
    eyebrow: 'Delivery update',
    heading: 'Your order has been picked up',
    intro: 'Your food is on its way. Keep an eye on your phone for the rider.',
    tone: 'crimson',
    subject: orderNumber => `Driver picked up your order #${orderNumber}`,
  },
  delivered: {
    eyebrow: 'Delivered',
    heading: 'Enjoy your meal',
    intro: 'Your Mad Krapow order has been delivered. Selamat makan!',
    tone: 'herb',
    subject: orderNumber => `Your Mad Krapow order #${orderNumber} has been delivered`,
  },
  failed: {
    eyebrow: 'Delivery issue',
    heading: 'We hit a snag with your delivery',
    intro: 'We encountered an issue delivering your order. Our team is reviewing it and will contact you shortly.',
    tone: 'amber',
    subject: orderNumber => `Issue with your Mad Krapow order #${orderNumber}`,
  },
  cancelled: {
    eyebrow: 'Delivery cancelled',
    heading: 'Your delivery was cancelled',
    intro: 'Your delivery has been cancelled. If you have questions, reply to this email and we will sort it out.',
    tone: 'amber',
    subject: orderNumber => `Delivery cancelled for order #${orderNumber}`,
  },
}

/**
 * Send the customer a branded update for a Lalamove delivery status.
 */
export async function sendShippingNotification(
  supabase: ServiceClient,
  orderId: string,
  status: string,
): Promise<void> {
  const { data: order } = await supabase
    .from('orders')
    .select('*')
    .eq('id', orderId)
    .single()

  if (!order) return

  const template = SHIPPING_EMAILS[status]
  if (template) {
    const to = await resolveOrderEmail(supabase, order as OrderLike)
    if (to) {
      const orderNumber = orderNumberFor(order as OrderLike)
      const { html, text } = renderBrandedEmail({
        preheader: template.intro,
        eyebrow: template.eyebrow,
        heading: template.heading,
        intro: template.intro,
        details: [
          { label: 'Order', value: `#${orderNumber}` },
          ...(template.details ? template.details(order as OrderLike) : []),
        ],
        cta: { label: 'Track your order', url: `${baseUrl()}/order/${order.id}` },
        tone: template.tone,
      })

      await sendEmail({
        to,
        subject: template.subject(orderNumber),
        html,
        text,
      })
    } else {
      console.warn('[Email] No customer email for order, skipping shipping notification:', orderId)
    }
  }

  const adminStatuses = ['failed', 'manual_review', 'cancelled']
  if (adminStatuses.includes(status)) {
    await sendAdminAlert(orderId, orderNumberFor(order as OrderLike), status)
  }
}

/**
 * Confirm a paid order to the customer. Called from the shared payment
 * finaliser, so it covers Stripe, Billplz and the checkout verify fallback.
 */
export async function sendOrderConfirmationEmail(
  supabase: ServiceClient,
  orderId: string,
): Promise<boolean> {
  const { data: order } = await supabase
    .from('orders')
    .select('*')
    .eq('id', orderId)
    .single()

  if (!order) return false

  const to = await resolveOrderEmail(supabase, order as OrderLike)
  if (!to) {
    console.warn('[Email] No customer email for order, skipping payment confirmation:', orderId)
    return false
  }

  const orderNumber = orderNumberFor(order as OrderLike)
  const isDelivery = (order.delivery_type || 'delivery') === 'delivery'
  const total = typeof order.total_cents === 'number' ? formatMoney(order.total_cents) : null

  const details: EmailDetail[] = [
    { label: 'Order', value: `#${orderNumber}` },
    ...(total ? [{ label: 'Total paid', value: total }] : []),
    { label: 'Fulfilment', value: isDelivery ? 'Delivery' : 'Self pickup' },
  ]

  const { html, text } = renderBrandedEmail({
    preheader: `Payment received for order #${orderNumber}. The wok is firing up.`,
    eyebrow: 'Payment received',
    heading: 'Order confirmed',
    intro: isDelivery
      ? 'We have received your payment and the kitchen is firing up your order. We will email you again when a rider is assigned.'
      : 'We have received your payment and the kitchen is firing up your order. We will let you know when it is ready for pickup.',
    details,
    cta: { label: 'View your order', url: `${baseUrl()}/order/${order.id}` },
    footnote: 'Keep this email handy — your order number is all you need at the counter or with the rider.',
  })

  return sendEmail({
    to,
    subject: `Order #${orderNumber} confirmed — Mad Krapow`,
    html,
    text,
  })
}

/**
 * Send admin alert email for delivery issues.
 */
async function sendAdminAlert(
  orderId: string,
  orderNumber: string,
  status: string,
): Promise<void> {
  const adminEmail = env.ADMIN_EMAIL || process.env.ADMIN_EMAIL
  if (!adminEmail) return

  // Surface the specific failure reason so admins don't have to look up what
  // each internal status means in their inbox. Subject format is unchanged so
  // existing email filters keep working.
  const reason =
    status === 'manual_review'
      ? 'Driver rejection limit reached — Lalamove could not assign a replacement driver.'
      : status === 'failed'
        ? 'Order expired — no driver was assigned within the Lalamove expiry window.'
        : status === 'cancelled'
          ? 'Delivery was cancelled.'
          : ''

  const { html, text } = renderBrandedEmail({
    preheader: `Delivery ${status} for order #${orderNumber}`,
    eyebrow: 'Admin alert',
    heading: 'Delivery needs attention',
    intro: reason || `The delivery status changed to ${status}.`,
    details: [
      { label: 'Order', value: `#${orderNumber}` },
      { label: 'Order ID', value: orderId },
      { label: 'Status', value: status },
    ],
    cta: { label: 'Open the admin dashboard', url: `${baseUrl()}/admin/orders` },
    tone: 'amber',
  })

  await sendEmail({
    to: adminEmail,
    subject: `[Admin] Delivery ${status} for order #${orderNumber}`,
    html,
    text,
  })
}
