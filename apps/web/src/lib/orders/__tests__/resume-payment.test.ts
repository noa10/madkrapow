import { describe, expect, it } from 'vitest'

import { getResumePayment } from '../resume-payment'

describe('getResumePayment', () => {
  /**
   * The customer this guards for: checkout redirected them to the gateway, but
   * the payment never completed (FPX handoff failed, browser closed, bank
   * timeout). The order row stays `pending` with its gateway reference
   * attached, and the order page must offer a way back to the payment.
   */
  const unpaidBillplzOrder = {
    status: 'pending',
    payment_method: 'billplz',
    billplz_bill_id: '60fe6ae1f19233ca',
  }

  it('offers the Billplz bill page for a pending Billplz order', () => {
    expect(getResumePayment(unpaidBillplzOrder)).toEqual({
      href: 'https://www.billplz.com/bills/60fe6ae1f19233ca',
      label: 'Complete Payment',
    })
  })

  it('never offers payment for a paid-out order', () => {
    for (const status of ['preparing', 'ready', 'accepted', 'delivered', 'collected']) {
      expect(getResumePayment({ ...unpaidBillplzOrder, status })).toBeNull()
    }
  })

  it('never offers payment for a cancelled order', () => {
    expect(getResumePayment({ ...unpaidBillplzOrder, status: 'cancelled' })).toBeNull()
  })

  it('returns nothing when the Billplz bill was never created', () => {
    expect(
      getResumePayment({ status: 'pending', payment_method: 'billplz', billplz_bill_id: null }),
    ).toBeNull()
  })

  it('returns nothing for non-Billplz payment methods', () => {
    expect(
      getResumePayment({ ...unpaidBillplzOrder, payment_method: 'stripe' }),
    ).toBeNull()
    expect(
      getResumePayment({ ...unpaidBillplzOrder, payment_method: 'cash' }),
    ).toBeNull()
    expect(getResumePayment({ ...unpaidBillplzOrder, payment_method: null })).toBeNull()
  })

  it('returns nothing for a missing bill id on any status', () => {
    expect(getResumePayment({ status: 'pending', payment_method: 'billplz' })).toBeNull()
  })

  it('ignores gateway references from a different provider', () => {
    // A Stripe session id is not a Billplz bill id: it must not be pasted into
    // the Billplz bill URL.
    expect(
      getResumePayment({
        status: 'pending',
        payment_method: 'stripe',
        billplz_bill_id: 'cs_test_123',
      }),
    ).toBeNull()
  })
})
