import { beforeEach, describe, expect, it, vi } from 'vitest'
import Stripe from 'stripe'
import type { NextRequest } from 'next/server'

const { finalize, createServerClient, orderSingle, updateSelect } = vi.hoisted(() => ({
  finalize: vi.fn(),
  createServerClient: vi.fn(),
  orderSingle: vi.fn(),
  updateSelect: vi.fn(),
}))

vi.mock('@/lib/validators/env', () => ({
  env: { STRIPE_SECRET_KEY: 'sk_test_offline', STRIPE_WEBHOOK_SECRET: 'whsec_offline_test' },
}))
vi.mock('@/lib/services/order-payment', () => ({ finalizePaidOrder: finalize }))
vi.mock('@supabase/ssr', () => ({ createServerClient }))

import { POST } from '@/app/api/webhooks/stripe/route'

const AMOUNT_CENTS = 2500
const orderRow = {
  id: 'order_offline',
  status: 'pending',
  stripe_session_id: 'cs_offline',
  total_cents: AMOUNT_CENTS,
}

interface SessionOverrides {
  tamper?: boolean
  sessionId?: string
  amountTotal?: number
}

function signedRequest(
  version: string,
  type: string,
  paymentStatus: string,
  { tamper = false, sessionId = 'cs_offline', amountTotal = AMOUNT_CENTS }: SessionOverrides = {},
): NextRequest {
  const payload = JSON.stringify({
    id: 'evt_offline', object: 'event', api_version: version, type,
    data: { object: {
      id: sessionId, object: 'checkout.session',
      metadata: { order_id: 'order_offline' },
      payment_intent: 'pi_offline', payment_status: paymentStatus,
      amount_total: amountTotal, currency: 'myr',
    } },
  })
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_offline_test' })
  return new Request('http://localhost/api/webhooks/stripe', {
    method: 'POST', headers: { 'stripe-signature': signature }, body: tamper ? `${payload} ` : payload,
  }) as NextRequest
}

describe('Stripe webhook with signed offline events', () => {
  let updateEqCalls: [string, unknown][]
  let updatePatch: Record<string, unknown> | null

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_offline_test')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'offline_service_role')
    finalize.mockResolvedValue({ outcome: 'advanced' })
    orderSingle.mockResolvedValue({ data: { ...orderRow }, error: null })
    updateSelect.mockResolvedValue({ data: [{ id: 'order_offline' }], error: null })
    updateEqCalls = []
    updatePatch = null

    createServerClient.mockReturnValue({
      from: () => ({
        select: () => ({ eq: () => ({ single: orderSingle }) }),
        update: (patch: Record<string, unknown>) => {
          updatePatch = patch
          const chain: { eq: (column: string, value: unknown) => typeof chain; select: typeof updateSelect } = {
            eq: (column, value) => {
              updateEqCalls.push([column, value])
              return chain
            },
            select: updateSelect,
          }
          return chain
        },
      }),
    })
  })

  it.each(['2026-09-30.endive', '2026-10-28.endive'])(
    'processes a paid checkout event rendered at %s', async (version) => {
      const response = await POST(signedRequest(version, 'checkout.session.completed', 'paid'))
      expect(response.status).toBe(200)
      expect(finalize).toHaveBeenCalledWith(expect.anything(), 'order_offline', {
        paymentPatch: { stripe_payment_intent_id: 'pi_offline' },
        stripePayment: { sessionId: 'cs_offline', amountTotal: AMOUNT_CENTS, currency: 'myr' },
        logLabel: 'Webhook',
      })
    },
  )

  it('defers an unpaid checkout until asynchronous payment succeeds', async () => {
    const pending = await POST(signedRequest('2026-09-30.endive', 'checkout.session.completed', 'unpaid'))
    expect(pending.status).toBe(200)
    expect(finalize).not.toHaveBeenCalled()

    const paid = await POST(signedRequest('2026-09-30.endive', 'checkout.session.async_payment_succeeded', 'paid'))
    expect(paid.status).toBe(200)
    expect(finalize).toHaveBeenCalledOnce()
  })

  it('cancels a pending order on asynchronous payment failure', async () => {
    const response = await POST(signedRequest('2026-09-30.endive', 'checkout.session.async_payment_failed', 'unpaid'))
    expect(response.status).toBe(200)
    expect(updatePatch).toEqual({ status: 'cancelled' })
    expect(updateEqCalls).toContainEqual(['id', 'order_offline'])
    expect(updateEqCalls).toContainEqual(['status', 'pending'])
    expect(updateEqCalls).toContainEqual(['stripe_session_id', 'cs_offline'])
    expect(updateEqCalls).toContainEqual(['total_cents', AMOUNT_CENTS])
    expect(finalize).not.toHaveBeenCalled()
  })

  it('flags a session that does not match the stored order for reconciliation', async () => {
    const response = await POST(
      signedRequest('2026-09-30.endive', 'checkout.session.completed', 'paid', { sessionId: 'cs_other' }),
    )
    expect(response.status).toBe(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('flags a payment amount that does not match the order for reconciliation', async () => {
    const response = await POST(
      signedRequest('2026-09-30.endive', 'checkout.session.completed', 'paid', { amountTotal: AMOUNT_CENTS + 100 }),
    )
    expect(response.status).toBe(500)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('rejects an altered payload before accessing the database', async () => {
    const response = await POST(signedRequest('2026-09-30.endive', 'checkout.session.completed', 'paid', { tamper: true }))
    expect(response.status).toBe(400)
    expect(createServerClient).not.toHaveBeenCalled()
    expect(finalize).not.toHaveBeenCalled()
  })
})
