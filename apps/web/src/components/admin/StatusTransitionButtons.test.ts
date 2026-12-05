import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { StatusTransitionButtons } from './StatusTransitionButtons'

const { getCachedAdminAuth, getAdminAuth, subscribeAdminAuth, role, setters } = vi.hoisted(() => ({
  role: { current: 'manager' },
  getCachedAdminAuth: vi.fn(),
  getAdminAuth: vi.fn(),
  subscribeAdminAuth: vi.fn(),
  setters: [] as ReturnType<typeof vi.fn>[],
}))

vi.mock('@/lib/admin/role-cache', () => ({ getCachedAdminAuth, getAdminAuth, subscribeAdminAuth }))
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const setter = vi.fn()
    setters.push(setter)
    return [typeof initial === 'function' ? initial() : initial, setter]
  },
  useCallback: (callback: unknown) => callback,
  useRef: (initial: unknown) => ({ current: initial }),
  // Run the effect so the role subscription under test is actually exercised.
  useEffect: (effect: () => void | (() => void)) => { effect() },
}))

function findButton(node: ReactNode, label: string): ReactElement<{ onClick: () => unknown }> | undefined {
  if (!isValidElement<{ children?: ReactNode; onClick?: () => unknown }>(node)) return undefined
  if (node.props.onClick && Children.toArray(node.props.children).includes(label)) {
    return node as ReactElement<{ onClick: () => unknown }>
  }
  return Children.toArray(node.props.children)
    .map((child) => findButton(child, label))
    .find((child) => child !== undefined)
}

function render(
  currentStatus = 'paid',
  isGrabFood = true,
  onStatusUpdate = vi.fn(),
  context: { source?: string; deliveryType?: string; kitchenStatus?: string | null } = {}
) {
  getCachedAdminAuth.mockReturnValue({ role: role.current })
  return StatusTransitionButtons({ orderId: 'order-1', currentStatus, isGrabFood, onStatusUpdate, ...context })
}

const label = 'Already marked ready in Grab'

beforeEach(() => {
  getAdminAuth.mockResolvedValue({ role: role.current })
  subscribeAdminAuth.mockReturnValue(vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  role.current = 'manager'
  setters.length = 0
})

describe('GrabFood local readiness confirmation', () => {
  it.each(['paid', 'preparing'])('offers confirmation for an eligible GrabFood order in %s', (status) => {
    expect(findButton(render(status), label)).toBeDefined()
  })

  it.each(['pending', 'ready', 'picked_up', 'delivered', 'cancelled'])('does not offer confirmation in %s', (status) => {
    expect(findButton(render(status), label)).toBeUndefined()
  })

  it('hides confirmation for non-GrabFood orders and non-managerial staff', () => {
    expect(findButton(render('preparing', false), label)).toBeUndefined()
    role.current = 'cashier'
    expect(findButton(render('preparing'), label)).toBeUndefined()
  })

  it('only sends the explicit local-only request after confirmation', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('window', { confirm })
    const onStatusUpdate = vi.fn()
    const button = findButton(render('paid', true, onStatusUpdate), label)
    expect(button).toBeDefined()

    await button?.props.onClick()
    expect(fetch).not.toHaveBeenCalled()
    await button?.props.onClick()

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('will not notify Grab'))
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/admin/orders/order-1/status')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(init.signal).toBeDefined()
    expect(JSON.parse(init.body)).toMatchObject({
      status: 'ready',
      alreadyMarkedReadyInGrab: true,
      request_id: expect.any(String),
    })
    expect(onStatusUpdate).toHaveBeenCalledWith('ready')
  })

  it('subscribes to the live role only for GrabFood orders', () => {
    getAdminAuth.mockResolvedValue({ role: 'manager' })
    subscribeAdminAuth.mockReturnValue(vi.fn())
    render('preparing', true)
    expect(subscribeAdminAuth).toHaveBeenCalledTimes(1)
    expect(getAdminAuth).toHaveBeenCalledTimes(1)

    subscribeAdminAuth.mockClear()
    getAdminAuth.mockClear()
    render('preparing', false)
    expect(subscribeAdminAuth).not.toHaveBeenCalled()
    expect(getAdminAuth).not.toHaveBeenCalled()
  })

  it('reports the actual returned status after marking a counter pickup ready', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, status: 'delivered' }),
    }))
    const onStatusUpdate = vi.fn()
    await findButton(render('preparing', false, onStatusUpdate), 'Mark Ready')?.props.onClick()
    expect(onStatusUpdate).toHaveBeenCalledWith('delivered')
  })

  it.each([
    ['missing status', async () => ({ success: true })],
    ['invalid status', async () => ({ status: 'bogus' })],
    ['malformed JSON', async () => { throw new SyntaxError('bad JSON') }],
  ])('falls back to the requested status for %s', async (_label, json) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json }))
    const onStatusUpdate = vi.fn()
    await findButton(render('preparing', false, onStatusUpdate), 'Mark Ready')?.props.onClick()
    expect(onStatusUpdate).toHaveBeenCalledWith('ready')
  })

  it('preserves server error handling and rolls the optimistic status back', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 409, json: async () => ({ error: 'Order changed' }),
    }))
    const onStatusUpdate = vi.fn()
    await findButton(render('preparing', false, onStatusUpdate), 'Mark Ready')?.props.onClick()
    expect(setters[2]).toHaveBeenCalledWith('Order changed')
    // Optimistic paint of the target, then a rollback to the previous status.
    expect(onStatusUpdate).toHaveBeenNthCalledWith(1, 'ready')
    expect(onStatusUpdate).toHaveBeenLastCalledWith('preparing')
  })

  it('does not optimistically paint a terminal status', async () => {
    let resolveFetch!: (value: unknown) => void
    const fetch = vi.fn(
      () => new Promise((resolve) => { resolveFetch = resolve })
    )
    vi.stubGlobal('fetch', fetch)
    const onStatusUpdate = vi.fn()
    const button = findButton(render('paid', false, onStatusUpdate), 'Cancel Order')
    expect(button).toBeDefined()

    void button!.props.onClick()
    await Promise.resolve()

    // Painting `cancelled` would make isTerminal true and unmount the whole
    // button group, hiding the in-flight spinner for the request.
    expect(onStatusUpdate).not.toHaveBeenCalled()

    resolveFetch({ ok: true, json: async () => ({ status: 'cancelled' }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onStatusUpdate).toHaveBeenLastCalledWith('cancelled')
  })

  it('keeps the ordinary Mark Ready request unchanged', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetch)
    await findButton(render('preparing'), 'Mark Ready')?.props.onClick()
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/admin/orders/order-1/status')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toMatchObject({ status: 'ready' })
    expect(JSON.parse(init.body)).not.toHaveProperty('alreadyMarkedReadyInGrab')
  })
})

describe('self-pickup completion', () => {
  const counterPickup = { source: 'counter', deliveryType: 'self_pickup' }

  it.each([
    ['counter take-away', 'counter'],
    ['web pickup', 'web'],
    ['telegram pickup', 'telegram'],
  ])('offers Complete Order for an existing ready %s', (_label, source) => {
    expect(
      findButton(
        render('ready', false, vi.fn(), { source, deliveryType: 'self_pickup' }),
        'Complete Order'
      )
    ).toBeDefined()
  })

  it.each([
    ['counter delivery', 'counter', 'delivery'],
    ['counter dine-in', 'counter', 'dine_in'],
    ['Grab pickup', 'grabfood', 'self_pickup'],
    ['foodpanda pickup', 'foodpanda', 'self_pickup'],
  ])('does not offer completion for a ready %s order', (_label, source, deliveryType) => {
    expect(
      findButton(render('ready', false, vi.fn(), { source, deliveryType }), 'Complete Order')
    ).toBeUndefined()
  })

  it('sends the completion request and reports the delivered status', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ success: true, status: 'delivered' }),
    })
    vi.stubGlobal('fetch', fetch)
    const onStatusUpdate = vi.fn()

    await findButton(render('ready', false, onStatusUpdate, counterPickup), 'Complete Order')
      ?.props.onClick()

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/admin/orders/order-1/status')
    expect(JSON.parse(init.body)).toMatchObject({ status: 'delivered' })
    expect(onStatusUpdate).toHaveBeenLastCalledWith('delivered')
  })

  it('offers Cancel Order for a completed counter take-away with kitchen state', () => {
    for (const kitchenStatus of ['paid', 'preparing', 'ready']) {
      expect(
        findButton(
          render('delivered', false, vi.fn(), { ...counterPickup, kitchenStatus }),
          'Cancel Order'
        )
      ).toBeDefined()
    }
  })

  it.each([
    ['web pickup', { source: 'web', deliveryType: 'self_pickup', kitchenStatus: 'paid' }],
    ['legacy pickup', { ...counterPickup, kitchenStatus: null }],
    ['delivery', { source: 'counter', deliveryType: 'delivery', kitchenStatus: 'paid' }],
  ])('does not offer cancellation for a delivered %s order', (_label, context) => {
    expect(findButton(render('delivered', false, vi.fn(), context), 'Cancel Order')).toBeUndefined()
  })
})
