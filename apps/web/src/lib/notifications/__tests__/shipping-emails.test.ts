import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    RESEND_API_KEY: 're_test',
    NEXT_PUBLIC_URL: 'https://madkrapow.com',
    ADMIN_EMAIL: 'alerts@madkrapow.com',
  } as Record<string, unknown>,
}))

vi.mock('@/lib/validators/env', () => ({ env: mockEnv }))

import {
  sendEmail,
  sendOrderConfirmationEmail,
  sendShippingNotification,
} from '../shipping-emails'

const fetchMock = vi.fn(async (..._args: Parameters<typeof fetch>) =>
  new Response(JSON.stringify({ id: 'email_1' }), { status: 200 }),
)

function makeClient(
  order: Record<string, unknown> | null,
  customer: { auth_user_id?: string } | null = null,
  authEmail: string | null = null,
) {
  return {
    from(table: string) {
      if (table === 'orders') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: order,
                error: order ? null : { message: 'not found' },
              }),
            }),
          }),
        }
      }
      if (table === 'customers') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: customer, error: null }),
            }),
          }),
        }
      }
      throw new Error(`Unexpected table: ${table}`)
    },
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: authEmail ? { email: authEmail } : null },
          error: null,
        }),
      },
    },
  }
}

function sentBody(call = 0) {
  return JSON.parse(String((fetchMock.mock.calls[call]?.[1] as RequestInit).body))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  mockEnv.RESEND_API_KEY = 're_test'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sendEmail', () => {
  it('posts through Resend with a text alternative', async () => {
    const sent = await sendEmail({
      to: 'customer@example.test',
      subject: 'Hello',
      html: '<p>Hello</p>',
      text: 'Hello',
    })

    expect(sent).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer re_test',
    })
    expect(sentBody()).toMatchObject({
      from: 'Mad Krapow <orders@madkrapow.com>',
      to: 'customer@example.test',
      subject: 'Hello',
      html: '<p>Hello</p>',
      text: 'Hello',
    })
  })

  it('skips without a configured key', async () => {
    mockEnv.RESEND_API_KEY = undefined
    expect(await sendEmail({ to: 'a@b.test', subject: 's', html: '<p>x</p>' })).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('sendShippingNotification', () => {
  it('uses the order email snapshot and sends a branded update', async () => {
    const client = makeClient({
      id: 'order-uuid',
      order_number: 'MK-1001',
      customer_email: ' Customer@Example.com ',
      customer_id: 'customer-1',
      driver_name: 'Ali',
      driver_plate_number: 'WXY 1234',
    })

    await sendShippingNotification(client as never, 'order-uuid', 'driver_assigned')

    expect(fetchMock).toHaveBeenCalledOnce()
    const body = sentBody()
    expect(body.to).toBe('customer@example.com')
    expect(body.subject).toContain('MK-1001')
    expect(body.html).toContain('#d91b41')
    expect(body.html).toContain('Ali')
    expect(body.html).toContain('WXY 1234')
    expect(body.text).toContain('Driver: Ali')
    expect(body.text).toContain('Plate: WXY 1234')
  })

  it('falls back to the linked auth user for orders without a snapshot', async () => {
    const client = makeClient(
      {
        id: 'order-uuid',
        order_number: 'MK-1002',
        customer_email: null,
        customer_id: 'customer-1',
      },
      { auth_user_id: 'auth-1' },
      'Login@Example.com',
    )

    await sendShippingNotification(client as never, 'order-uuid', 'in_transit')

    expect(sentBody().to).toBe('login@example.com')
    expect(sentBody().subject).toContain('picked up')
  })

  it('does not send when no customer email can be resolved', async () => {
    const client = makeClient({
      id: 'order-uuid',
      order_number: 'MK-1003',
      customer_email: null,
      customer_id: null,
    })

    await sendShippingNotification(client as never, 'order-uuid', 'delivered')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('still alerts the admin about a failed delivery without a customer email', async () => {
    const client = makeClient({
      id: 'order-uuid',
      order_number: 'MK-1004',
      customer_email: null,
      customer_id: null,
    })

    await sendShippingNotification(client as never, 'order-uuid', 'failed')

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(sentBody().to).toBe('alerts@madkrapow.com')
    expect(sentBody().subject).toBe('[Admin] Delivery failed for order #MK-1004')
  })
})

describe('sendOrderConfirmationEmail', () => {
  it('sends the paid confirmation with the formatted total', async () => {
    const client = makeClient({
      id: 'order-uuid',
      order_number: 'MK-2002',
      customer_email: 'customer@example.test',
      total_cents: 12550,
      delivery_type: 'delivery',
    })

    const sent = await sendOrderConfirmationEmail(client as never, 'order-uuid')

    expect(sent).toBe(true)
    const body = sentBody()
    expect(body.subject).toBe('Order #MK-2002 confirmed — Mad Krapow')
    expect(body.html).toContain('Order confirmed')
    expect(body.text).toContain('Total paid: RM 125.50')
    expect(body.text).toContain('Fulfilment: Delivery')
  })
})
