/**
 * Pure derivation of a "complete payment" affordance for unpaid checkout orders.
 *
 * The gateway redirect can fail without the customer ever paying — an FPX
 * handoff that bounces, a browser closed mid-payment, a bank timeout. The
 * order row stays `pending` with the gateway reference still attached, and
 * without this the customer has no way back to the payment: the money the
 * order page shows is "Unpaid" with no next step.
 *
 * Billplz bills have a durable public URL (`/bills/<bill id>`), so resuming a
 * payment is a plain link. Stripe Checkout sessions do not expose their URL
 * after creation (it would need a server round-trip to re-read or re-create
 * the session), so Stripe deliberately yields `null` here for now.
 */

export interface ResumePayment {
  href: string
  label: string
}

export interface ResumePaymentOrder {
  status: string
  payment_method?: string | null
  billplz_bill_id?: string | null
}

export function getResumePayment(order: ResumePaymentOrder): ResumePayment | null {
  if (order.status !== 'pending') return null
  if (order.payment_method !== 'billplz') return null
  if (!order.billplz_bill_id) return null

  return {
    href: `https://www.billplz.com/bills/${order.billplz_bill_id}`,
    label: 'Complete Payment',
  }
}
