import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  values: [] as unknown[], index: 0, id: 'one',
  effects: [] as Array<() => void | (() => void)>,
  rpcCalls: [] as Array<{ fn: string; params: unknown }>,
  rpcRequests: [] as Array<(value: { data: unknown; error: { message: string } | null }) => void>,
  update: undefined as ((payload: { new: unknown }) => void) | undefined,
  shipmentUpdate: undefined as (() => void) | undefined,
  deferShipment: false,
  shipmentRequests: [] as Array<(value: { data: unknown }) => void>,
  retryRef: { current: null as (() => void) | null },
}))
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = state.index++
    if (!(index in state.values)) state.values[index] = initial
    return [state.values[index], (value: unknown) => {
      state.values[index] = typeof value === 'function' ? value(state.values[index]) : value
    }]
  },
  useRef: () => state.retryRef,
  useEffect: (effect: () => void | (() => void)) => { state.effects.push(effect) },
}))
vi.mock('next/navigation', () => ({ useParams: () => ({ id: state.id }) }))
vi.mock('@/lib/supabase/client', () => ({
  getBrowserClient: () => {
    const from = (table: string) => {
      const query = {
        select: () => query, eq: () => query, order: () => query, limit: () => query,
        single: () => Promise.resolve({ data: null, error: null }),
        maybeSingle: () => table === 'lalamove_shipments' && state.deferShipment
          ? new Promise((resolve) => state.shipmentRequests.push(resolve))
          : Promise.resolve({ data: null, error: null }),
        then: (resolve: (value: unknown) => void) => Promise.resolve({ data: [] }).then(resolve),
      }
      return query
    }
    const channel = {
      on: (_type: string, filter: { table: string }, callback: (payload: { new: unknown }) => void) => {
        if (filter.table === 'orders') state.update = callback
        if (filter.table === 'lalamove_shipments') state.shipmentUpdate = () => callback({ new: null })
        return channel
      },
      subscribe: () => channel,
    }
    return {
      from,
      rpc: (fn: string, params: unknown) => {
        state.rpcCalls.push({ fn, params })
        return new Promise((resolve) => state.rpcRequests.push(resolve))
      },
      channel: () => channel,
      removeChannel: vi.fn(),
    }
  },
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

import AdminOrderDetailPage from './page'
import { GrabDeliveryStatusCard } from '@/components/admin/orders/GrabDeliveryStatusCard'

const order = {
  id: 'one', display_code: 'ABC', status: 'paid', source: 'grabfood',
  created_at: '2026-01-01T00:00:00Z', delivery_type: 'pickup',
  total_cents: 1000, delivery_fee_cents: 0, order_items: [],
}

const detailPayload = (overrides: {
  order?: Record<string, unknown>
  events?: unknown[]
  shipment?: unknown
  customer?: unknown
  payment_claimed_by_diner?: boolean
} = {}) => ({
  order: { ...order, order_items: [], ...(overrides.order ?? {}) },
  events: overrides.events ?? [],
  shipment: overrides.shipment ?? null,
  customer: overrides.customer ?? null,
  payment_claimed_by_diner: overrides.payment_claimed_by_diner ?? false,
})

const flush = async (turns = 8) => {
  for (let i = 0; i < turns; i++) await Promise.resolve()
}

const renderDetail = () => {
  const page = AdminOrderDetailPage()
  return page.type(page.props)
}

type ElementLike = { props?: Record<string, unknown> }
const findByAriaLabel = (node: unknown, label: string): ElementLike | undefined => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findByAriaLabel(child, label)
      if (match) return match
    }
    return undefined
  }
  if (!node || typeof node !== 'object') return undefined
  const element = node as ElementLike
  if (element.props?.['aria-label'] === label) return element
  return findByAriaLabel(element.props?.children, label)
}
const containsText = (node: unknown, text: string): boolean => {
  if (typeof node === 'string') return node.includes(text)
  if (Array.isArray(node)) return node.some((child) => containsText(child, text))
  if (!node || typeof node !== 'object') return false
  return containsText((node as ElementLike).props?.children, text)
}

describe('order detail layout', () => {
  it('gives print actions a separate mobile row and keeps status steps in reading order', () => {
    state.index = 0; state.id = 'one'
    state.values = [{ ...order, created_at: '2026-01-01T12:00:00' }, null, false, null, [], null, false]
    const view = renderDetail()
    const header = view.props.children[2].props.children[0]
    expect(header.props.className).toContain('flex-col')
    expect(findByAriaLabel(header, 'Print actions')?.props?.className).toContain('w-full')
    const flow = findByAriaLabel(view, 'Order status history')
    expect(flow?.props?.className).toContain('flex-col')
    expect(flow?.props?.className).toContain('md:flex-row')
    const steps = flow?.props?.children as ElementLike[]
    expect(steps.map(step => step.props?.['aria-current'])).toEqual([
      undefined, 'step', undefined, undefined, undefined, undefined,
    ])
    expect(containsText(steps[1], 'Paid')).toBe(true)
    expect(containsText(steps[1], 'Jan 1')).toBe(true)
  })
})

describe('order detail refresh errors', () => {
  it.each(['grabfood', 'web'])('shows the Grab delivery card only for GrabFood (source %s)', (source) => {
    state.index = 0; state.id = 'one'
    state.values = [{ ...order, source, channel_orders: [] }, null, false, null, [], null, false]
    const children = renderDetail().props.children[2].props.children
    const card = children.find((child: { type?: unknown } | null) => child?.type === GrabDeliveryStatusCard)
    expect(Boolean(card)).toBe(source === 'grabfood')
  })
  it('does not expose order actions until payment claim status is known', () => {
    state.index = 0; state.id = 'one'
    state.values = [order, null, false, null, [], null, null]
    const view = renderDetail()
    expect(view.type).toBe('div')
    expect(view.props.children[2].type).toBe('fieldset')
    expect(view.props.children[2].props.disabled).toBe(true)
  })

  it('keys the detail view by order id so related state is reset on navigation', () => {
    state.id = 'one'; const first = AdminOrderDetailPage()
    state.id = 'two'; const second = AdminOrderDetailPage()
    expect(first.key).toBe('one')
    expect(second.key).toBe('two')
    state.id = 'one'
  })

  it('calls the get_order_detail RPC with the order id', async () => {
    state.index = 0; state.id = 'one'; state.values = []; state.effects = []
    state.rpcCalls = []; state.rpcRequests = []
    renderDetail()
    const cleanup = state.effects[0]() as () => void
    expect(state.rpcCalls[0]).toEqual({ fn: 'get_order_detail', params: { p_order_id: 'one' } })
    state.rpcRequests[0]({ data: detailPayload(), error: null })
    await flush()
    cleanup()
  })

  it('ignores an in-flight shipment poll after the detail view is removed', async () => {
    vi.useFakeTimers()
    try {
      const shipment = { dispatch_status: 'in_transit' }
      state.index = 0; state.values = [order, shipment, false, null, [], null, false]; state.effects = []
      state.shipmentRequests = []; state.deferShipment = true
      renderDetail()
      const cleanup = state.effects[1]() as () => void
      await vi.advanceTimersByTimeAsync(20000)
      cleanup()
      state.shipmentRequests[0]({ data: { dispatch_status: 'completed' } })
      await Promise.resolve()
      expect(state.values[1]).toEqual(shipment)
    } finally { state.deferShipment = false; vi.useRealTimers() }
  })

  it('blocks the loaded view when a payment claim refresh fails', async () => {
    vi.useFakeTimers()
    try {
      state.index = 0; state.values = []; state.effects = []
      state.rpcRequests = []; state.rpcCalls = []
      renderDetail()
      const cleanup = state.effects[0]() as () => void
      state.rpcRequests[0]({ data: detailPayload(), error: null })
      await flush()
      state.update!({ new: { ...order, status: 'preparing' } })
      await vi.advanceTimersByTimeAsync(200)
      state.rpcRequests[1]({ data: null, error: { message: 'offline' } })
      await flush(4)
      state.index = 0
      const view = renderDetail()
      expect(view.type).toBe('div')
      expect(view.props.children[2].props.disabled).toBe(true)
      expect(state.values[7]).toContain('Unable to verify payment')
      cleanup()
    } finally { vi.useRealTimers() }
  })

  it('keeps the order visible and actions disabled through a failed realtime claim check and retry', async () => {
    vi.useFakeTimers()
    try {
      state.index = 0; state.id = 'one'; state.values = []; state.effects = []
      state.rpcRequests = []; state.rpcCalls = []
      renderDetail(); const cleanup = state.effects[0]() as () => void
      state.rpcRequests[0]({ data: detailPayload(), error: null })
      await flush()
      state.update!({ new: { ...order, source: 'web', status: 'preparing' } })
      await vi.advanceTimersByTimeAsync(200)
      state.rpcRequests[1]({ data: null, error: { message: 'offline' } })
      await flush(4)
      state.index = 0; let view = renderDetail()
      expect(view.type).toBe('div')
      expect(view.props.children[2].props.disabled).toBe(true)
      view.props.children[1].props.children[1].props.onClick()
      state.rpcRequests[2]({ data: detailPayload(), error: null })
      await flush()
      state.index = 0; view = renderDetail()
      expect(view.props.children[2].props.disabled).toBe(false)
      cleanup()
    } finally { vi.useRealTimers() }
  })

  it('does not show the previous order after navigating to another id', () => {
    state.index = 0; state.id = 'two'
    state.values = [order, null, false, 'offline', [], null, false]
    expect(renderDetail().type).not.toBe('div')
    state.id = 'one'
  })

  it.each([true, false])('accepts an older successful snapshot when the newer refresh fails (failure first: %s)', async (failureFirst) => {
    vi.useFakeTimers()
    try {
      state.index = 0; state.id = 'one'; state.values = []; state.effects = []
      state.rpcRequests = []; state.rpcCalls = []
      renderDetail()
      const cleanup = state.effects[0]() as () => void
      state.update!({ new: { ...order, status: 'preparing' } })
      await vi.advanceTimersByTimeAsync(200)
      if (failureFirst) {
        state.rpcRequests[0]({ data: null, error: { message: 'offline' } })
        await flush()
        state.rpcRequests[1]({ data: detailPayload({ order: { status: 'preparing' } }), error: null })
        await flush()
      } else {
        state.rpcRequests[0]({ data: detailPayload({ order: { status: 'preparing' } }), error: null })
        await flush()
        state.rpcRequests[1]({ data: null, error: { message: 'offline' } })
        await flush()
      }
      expect(state.values[0]).toMatchObject({ id: 'one', status: 'preparing' })
      expect(state.values[2]).toBe(false)
      cleanup()
    } finally { vi.useRealTimers() }
  })

  it('keeps a loaded order visible after a refresh fails', () => {
    state.index = 0
    state.values = [order, null, false, 'offline', [], null, false]
    const result = renderDetail()
    expect(result.type).toBe('div')
  })

  it('shows an error instead of an empty order when the initial RPC fails', async () => {
    state.index = 0; state.id = 'one'; state.values = []; state.effects = []
    state.rpcRequests = []; state.rpcCalls = []
    renderDetail()
    const cleanup = state.effects[0]() as () => void
    state.rpcRequests[0]({ data: null, error: { message: 'boom' } })
    await flush(4)
    state.index = 0
    const view = renderDetail()
    expect(view.type).not.toBe('div')
    expect(view.props.className).toContain('border-red-200')
    expect(containsText(view, 'boom')).toBe(true)
    cleanup()
  })

  it('coalesces a burst of realtime order and shipment events into one RPC refresh', async () => {
    vi.useFakeTimers()
    try {
      state.index = 0; state.id = 'one'; state.values = []; state.effects = []
      state.rpcRequests = []; state.rpcCalls = []
      renderDetail()
      const cleanup = state.effects[0]() as () => void
      state.rpcRequests[0]({ data: detailPayload(), error: null })
      await flush()
      state.update!({ new: order })
      state.shipmentUpdate!()
      state.update!({ new: order })
      await vi.advanceTimersByTimeAsync(200)
      expect(state.rpcRequests).toHaveLength(2)
      state.rpcRequests[1]({ data: detailPayload(), error: null })
      await flush()
      cleanup()
    } finally { vi.useRealTimers() }
  })

  it('offers print controls in the order header', () => {
    state.index = 0; state.id = 'one'
    state.values = [order, null, false, null, [], null, false]
    const view = renderDetail()
    expect(findByAriaLabel(view, 'Print order')).toBeDefined()
    expect(findByAriaLabel(view, 'Print actions')).toBeDefined()
  })
})
