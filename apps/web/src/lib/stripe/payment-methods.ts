import type Stripe from 'stripe'

/**
 * Payment methods allowed at Stripe Checkout.
 *
 * `allowed_payment_method_types` filters the account's dynamically eligible
 * methods; it cannot enable a method the account does not have. Listing FPX
 * here is therefore safe for accounts without the capability (Stripe omits it)
 * and lets FPX appear automatically once the account becomes eligible.
 */
export const STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES: Stripe.Checkout.SessionCreateParams.AllowedPaymentMethodType[] = [
  'card',
  'grabpay',
  'fpx',
]
