import { describe, expect, it, vi, beforeEach } from 'vitest'

const requireRoleMock = vi.fn()
const sendOrderStatusNotificationMock = vi.fn()
const beginGrabOrderReadyMock = vi.fn()
const sendGrabOrderReadyAckMock = vi.fn()
const scheduledTasks: Array<() => Promise<void>> = []
const serviceClient = {}
vi.mock('@/lib/grabfood/order-actions', () => ({
  beginGrabOrderReady: (...args: unknown[]) => beginGrabOrderReadyMock(...args),
  sendGrabOrderReadyAck: (...args: unknown[]) => sendGrabOrderReadyAckMock(...args),
}))
vi.mock('@/lib/grabfood/schedule', () => ({
  scheduleAfterResponse: (task: () => Promise<void>) => {
    scheduledTasks.push(task)
  },
}))
vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => serviceClient,
}))
vi.mock('@/lib/bots/order-notifications', () => ({
  sendOrderStatusNotification: (...args: unknown[]) => sendOrderStatusNotificationMock(...args),
}))
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (req: unknown, roles: string[]) => requireRoleMock(req, roles),
}))

import { POST } from '../route'

const ORDER_ID = '11111111-1111-4111-8111-111111111111'

function makeRequest(
  status: string,
  extra: Record<string, unknown> = {}
): Request {
  return new Request(`http://localhost/api/admin/orders/${ORDER_ID}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, ...extra }),
    headers: { 'Content-Type': 'application/json' },
  }) as unknown as Request
}

function context() {
  return { params: Promise.resolve({ id: ORDER_ID }) }
}

function clientFor(
  currentStatus: string,
  deliveryType = 'dine_in',
  source = 'web',
  conflict = false,
  options: { rereadStatus?: string | null; kitchenStatus?: string | null } = {}
) {
  const { rereadStatus, kitchenStatus = null } = options
  const updates: Record<string, unknown>[] = []
  const events: Record<string, unknown>[] = []
  let orderReads = 0
  const client = {
    updates,
    events,
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          single: async () => {
            if (table !== 'orders') return { data: null, error: null }
            orderReads += 1
            const status =
              orderReads === 1 ? currentStatus : rereadStatus ?? currentStatus
            return {
              data: {
                status,
                delivery_type: deliveryType,
                source,
                kitchen_status: kitchenStatus,
                order_number: 'MK-1001',
                bot_session_id: source === 'telegram' ? 'session-1' : null,
                payment_method: source === 'telegram' ? 'stripe' : null,
              },
              error: null,
            }
          },
        }),
      }),
      update: (patch: Record<string, unknown>) => {
        updates.push(patch)
        return {
          eq: () => ({
            eq: () => ({
              select: async () => ({
                data: conflict ? [] : [{ id: 'order-row' }],
                error: null,
              }),
            }),
          }),
        }
      },
      insert: async (event: Record<string, unknown>) => {
        if (table === 'order_events') events.push(event)
        return { error: null }
      },
    }),
  }
  return client
}

function auth(
  role: string,
  currentStatus: string,
  deliveryType = 'dine_in',
  source = 'web',
  conflict = false,
  options: { rereadStatus?: string | null; kitchenStatus?: string | null } = {}
) {
  const client = clientFor(
    currentStatus,
    deliveryType,
    source,
    conflict,
    options
  )
  return {
    client,
    user: { id: 'staff-user', app_metadata: { role } },
    supabase: client,
  }
}

// The route hands the customer notification to `after()`, which the mock above
// parks in `scheduledTasks`. Run them before asserting on the notification.
async function flushScheduled() {
  for (const task of scheduledTasks.splice(0)) await task()
}

describe('POST /api/admin/orders/[id]/status role gates', () => {
  beforeEach(() => {
    requireRoleMock.mockReset()
    sendOrderStatusNotificationMock.mockReset()
    scheduledTasks.length = 0
    beginGrabOrderReadyMock.mockReset()
    sendGrabOrderReadyAckMock.mockReset()
    scheduledTasks.length = 0
  })

  it('uses only the queued notification when a Telegram pickup is ready', async () => {
    requireRoleMock.mockResolvedValue(auth('kitchen', 'preparing', 'self_pickup', 'telegram'))
    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    await flushScheduled()
    expect(sendOrderStatusNotificationMock).not.toHaveBeenCalled()
  })

  it.each(['paid', 'cancelled'])(
    'keeps a pending Telegram pickup out of manual %s transitions', async target => {
      const session = auth('manager', 'pending', 'self_pickup', 'telegram')
      requireRoleMock.mockResolvedValue(session)
      const response = await POST(makeRequest(target) as never, context() as never)
      expect(response.status).toBe(409)
      expect(session.client.updates).toEqual([])
    }
  )

  it('lets a cashier advance a paid ticket to preparing', async () => {
    const session = auth('cashier', 'paid')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)
    expect(response.status).toBe(200)
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'preparing' }),
    ])
  })

  it('lets the kitchen mark a preparing ticket ready', async () => {
    const session = auth('kitchen', 'preparing')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
  })

  it('completes a preparing POS take-away order when marked ready', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'delivered' })
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'delivered' }),
    ])
    expect(session.client.events).toEqual([
      expect.objectContaining({
        old_value: { status: 'preparing' },
        new_value: { status: 'delivered' },
      }),
    ])
    await flushScheduled()
    expect(sendOrderStatusNotificationMock).toHaveBeenCalledWith(ORDER_ID, 'delivered', {
      order_number: 'MK-1001',
      source: 'counter',
    })
  })

  it('does not complete an unpaid POS takeaway', async () => {
    const session = auth('kitchen', 'pending', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(400)
    expect(session.client.updates).toEqual([])
    expect(session.client.events).toEqual([])
    expect(sendOrderStatusNotificationMock).not.toHaveBeenCalled()
  })

  it('does not complete a POS takeaway if its status changed concurrently', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'counter', true)
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(409)
    expect(session.client.events).toEqual([])
    expect(sendOrderStatusNotificationMock).not.toHaveBeenCalled()
  })

  it('completes an existing ready POS take-away order', async () => {
    const session = auth('kitchen', 'ready', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('delivered') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'delivered' })
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'delivered' }),
    ])
    expect(session.client.events).toEqual([
      expect.objectContaining({
        old_value: { status: 'ready' },
        new_value: { status: 'delivered' },
      }),
    ])
    await flushScheduled()
    expect(sendOrderStatusNotificationMock).toHaveBeenCalledWith(ORDER_ID, 'delivered', {
      order_number: 'MK-1001',
      source: 'counter',
    })
  })

  it('does not complete a ready POS takeaway if its status changed concurrently', async () => {
    const session = auth('kitchen', 'ready', 'self_pickup', 'counter', true)
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('delivered') as never, context() as never)
    expect(response.status).toBe(409)
    expect(session.client.events).toEqual([])
    expect(sendOrderStatusNotificationMock).not.toHaveBeenCalled()
  })

  it('completes an existing ready web pickup order', async () => {
    const session = auth('kitchen', 'ready', 'self_pickup', 'web')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('delivered') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'delivered' })
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'delivered' }),
    ])
    expect(session.client.events).toEqual([
      expect.objectContaining({
        old_value: { status: 'ready' },
        new_value: { status: 'delivered' },
      }),
    ])
    await flushScheduled()
    expect(sendOrderStatusNotificationMock).toHaveBeenCalledWith(ORDER_ID, 'delivered', {
      order_number: 'MK-1001',
      source: 'web',
    })
  })

  it.each([
    ['delivery', 'delivery', 'counter'],
    ['dine-in', 'dine_in', 'counter'],
    ['Grab pickup', 'self_pickup', 'grabfood'],
    ['foodpanda pickup', 'self_pickup', 'foodpanda'],
  ])('does not let a ready %s order jump to delivered', async (_label, deliveryType, source) => {
    const session = auth('kitchen', 'ready', deliveryType, source)
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('delivered') as never, context() as never)
    expect(response.status).toBe(400)
    expect(session.client.updates).toEqual([])
    expect(session.client.events).toEqual([])
  })

  it('keeps rejecting delivered for a counter take-away that is not ready', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('delivered') as never, context() as never)
    expect(response.status).toBe(400)
    expect(session.client.updates).toEqual([])
  })

  it('commits the Grab pickup locally and schedules the provider ack', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'grabfood')
    requireRoleMock.mockResolvedValue(session)
    beginGrabOrderReadyMock.mockResolvedValue({
      ok: true,
      claimToken: 'claim-token',
      claimState: 'pending',
    })
    sendGrabOrderReadyAckMock.mockResolvedValue({ ok: true })

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      success: true,
      status: 'ready',
      grabAck: 'pending',
    })
    expect(beginGrabOrderReadyMock).toHaveBeenCalledWith(serviceClient, ORDER_ID)
    expect(scheduledTasks).toHaveLength(1)

    await scheduledTasks[0]()
    expect(sendGrabOrderReadyAckMock).toHaveBeenCalledWith(serviceClient, ORDER_ID, {
      claimToken: 'claim-token',
    })
    expect(session.client.updates).toEqual([])
  })

  it('does not fail the local ready transition when the Grab ack fails later', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'grabfood')
    requireRoleMock.mockResolvedValue(session)
    beginGrabOrderReadyMock.mockResolvedValue({
      ok: true,
      claimToken: 'claim-token',
      claimState: 'pending',
    })
    sendGrabOrderReadyAckMock.mockResolvedValue({
      ok: false,
      status: 502,
      error: 'Grab unavailable',
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'ready' })

    await scheduledTasks[0]()
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('surfaces a Grab claim that needs review without failing the staff action', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'grabfood')
    requireRoleMock.mockResolvedValue(session)
    beginGrabOrderReadyMock.mockResolvedValue({
      ok: true,
      claimState: 'uncertain',
      needsReview: true,
      warning: 'Check the Grab merchant app before retrying.',
    })

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      success: true,
      status: 'ready',
      grabAck: 'uncertain',
      warning: 'Check the Grab merchant app before retrying.',
    })
    expect(scheduledTasks).toHaveLength(0)
  })

  it('reports a Grab claim that could not be created', async () => {
    const session = auth('kitchen', 'preparing', 'self_pickup', 'grabfood')
    requireRoleMock.mockResolvedValue(session)
    beginGrabOrderReadyMock.mockResolvedValue({
      ok: false,
      status: 503,
      error: 'Could not claim the Grab notification. Please retry.',
    })

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: 'Could not claim the Grab notification. Please retry.',
    })
    expect(scheduledTasks).toHaveLength(0)
  })

  it.each([
    ['dine-in', 'dine_in', 'counter'],
    ['web pickup', 'self_pickup', 'web'],
    ['delivery', 'delivery', 'counter'],
  ])('keeps %s orders ready when marked ready', async (_label, deliveryType, source) => {
    const session = auth('kitchen', 'preparing', deliveryType, source)
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'ready' })
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'ready' }),
    ])
  })

  it('lets a manager cancel a completed POS take-away', async () => {
    const session = auth('manager', 'delivered', 'self_pickup', 'counter', false, { kitchenStatus: 'preparing' })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, status: 'cancelled' })
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ])
    expect(session.client.events).toEqual([
      expect.objectContaining({
        old_value: { status: 'delivered' },
        new_value: { status: 'cancelled' },
      }),
    ])
  })

  it('does not let a cashier cancel a completed POS take-away', async () => {
    const session = auth('cashier', 'delivered', 'self_pickup', 'counter', false, { kitchenStatus: 'paid' })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(403)
    expect(session.client.updates).toEqual([])
  })

  it('does not let a delivered web pickup be cancelled through the POS path', async () => {
    const session = auth('manager', 'delivered', 'self_pickup', 'web', false, { kitchenStatus: 'paid' })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(400)
    expect(session.client.updates).toEqual([])
  })

  it('does not let a legacy delivered counter pickup without kitchen state be cancelled', async () => {
    const session = auth('manager', 'delivered', 'self_pickup', 'counter', false, { kitchenStatus: null })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(400)
    expect(session.client.updates).toEqual([])
  })

  it('stops a cashier from marking an order paid manually', async () => {
    const session = auth('cashier', 'pending')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('paid') as never, context() as never)
    expect(response.status).toBe(403)
    expect(session.client.updates).toEqual([])
  })

  it('stops the kitchen from cancelling an order', async () => {
    const session = auth('kitchen', 'paid')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(403)
    expect(session.client.updates).toEqual([])
  })

  it('lets a cashier void an abandoned pending table order', async () => {
    const session = auth('cashier', 'pending', 'dine_in')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(200)
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ])
  })

  it('does not let a cashier cancel a pending web delivery order', async () => {
    const session = auth('cashier', 'pending', 'delivery', 'web')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(403)
    expect(session.client.updates).toEqual([])
  })

  it('lets a cashier void an unpaid pay-later take-away order', async () => {
    const session = auth('cashier', 'pending', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(200)
    expect(session.client.updates).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ])
  })

  it('does not let the kitchen void a pending table order', async () => {
    const session = auth('kitchen', 'pending', 'dine_in')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('cancelled') as never, context() as never)
    expect(response.status).toBe(403)
  })

  it('lets an admin mark a web order paid manually', async () => {
    const session = auth('admin', 'pending', 'delivery', 'web')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('paid') as never, context() as never)
    expect(response.status).toBe(200)
  })

  it('does not let an admin mark a POS pay-later order paid outside settle', async () => {
    const session = auth('admin', 'pending', 'self_pickup', 'counter')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('paid') as never, context() as never)
    expect(response.status).toBe(403)
    expect((await response.json()).error).toMatch(/settle flow/i)
    expect(session.client.updates).toEqual([])
  })

  it('returns 409 when the order changed concurrently', async () => {
    const session = auth('cashier', 'paid', 'dine_in', 'counter', true)
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatch(/state changed/i)
  })

  it('still rejects non-canonical transitions', async () => {
    const session = auth('kitchen', 'ready')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)
    expect(response.status).toBe(400)
  })

  it('does not leak database error text to the client', async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: null,
              error: { message: 'relation "orders" secret internal detail' },
            }),
          }),
        }),
      }),
    }
    requireRoleMock.mockResolvedValue({
      user: { id: 'staff-user', app_metadata: { role: 'admin' } },
      supabase: client,
    })

    const response = await POST(makeRequest('preparing') as never, context() as never)

    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body.error).toBe('Failed to load order')
    expect(JSON.stringify(body)).not.toContain('secret internal detail')
  })
})

describe('POST /api/admin/orders/[id]/status idempotency', () => {
  beforeEach(() => {
    requireRoleMock.mockReset()
    sendOrderStatusNotificationMock.mockReset()
    beginGrabOrderReadyMock.mockReset()
    sendGrabOrderReadyAckMock.mockReset()
    scheduledTasks.length = 0
  })

  it('returns an idempotent success when the order is already at the target status', async () => {
    const session = auth('cashier', 'preparing')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      status: 'preparing',
      already: true,
    })
    expect(session.client.updates).toEqual([])
    expect(session.client.events).toEqual([])
    expect(sendOrderStatusNotificationMock).not.toHaveBeenCalled()
  })

  it('does not re-notify Grab when a Grab order is already ready', async () => {
    const session = auth('kitchen', 'ready', 'self_pickup', 'grabfood')
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('ready') as never, context() as never)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      status: 'ready',
      already: true,
    })
    expect(beginGrabOrderReadyMock).not.toHaveBeenCalled()
    expect(session.client.updates).toEqual([])
  })

  it('writes request_id into the status_changed order event', async () => {
    const session = auth('cashier', 'paid')
    requireRoleMock.mockResolvedValue(session)
    const requestId = '22222222-2222-4222-8222-222222222222'

    const response = await POST(
      makeRequest('preparing', { request_id: requestId }) as never,
      context() as never
    )

    expect(response.status).toBe(200)
    expect(session.client.events).toEqual([
      expect.objectContaining({
        event_type: 'status_changed',
        new_value: { status: 'preparing', request_id: requestId },
      }),
    ])
  })

  it('returns an idempotent success when the compare-and-set loses to the same target', async () => {
    const session = auth('cashier', 'paid', 'dine_in', 'counter', true, { rereadStatus: 'preparing' })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      status: 'preparing',
      already: true,
    })
    expect(session.client.events).toEqual([])
  })

  it('returns 409 when the re-read shows a genuinely different state', async () => {
    const session = auth('cashier', 'paid', 'dine_in', 'counter', true, { rereadStatus: 'cancelled' })
    requireRoleMock.mockResolvedValue(session)

    const response = await POST(makeRequest('preparing') as never, context() as never)

    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatch(/state changed/i)
    expect(session.client.events).toEqual([])
  })
})
