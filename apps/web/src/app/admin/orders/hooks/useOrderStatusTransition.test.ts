import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOrderStatusTransition } from './useOrderStatusTransition'

const { setters, addToast } = vi.hoisted(() => ({
  setters: [] as ReturnType<typeof vi.fn>[],
  addToast: vi.fn(),
}))

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const setter = vi.fn()
    setters.push(setter)
    return [initial, setter]
  },
  useCallback: (callback: unknown) => callback,
  useRef: (initial: unknown) => ({ current: initial }),
  useLayoutEffect: (effect: () => void) => effect(),
}))
vi.mock('@/stores/toast', () => ({
  useToastStore: (selector: (state: { addToast: typeof addToast }) => unknown) => selector({ addToast }),
}))

function startTransition(response: unknown, fetchImpl?: typeof fetch) {
  vi.stubGlobal(
    'fetch',
    fetchImpl ? vi.fn(fetchImpl) : vi.fn().mockResolvedValue(response)
  )
  const onStatusChange = vi.fn()
  // React hooks are replaced with test doubles in this lightweight harness.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const hook = useOrderStatusTransition({
    orderId: 'order-1',
    currentStatus: 'preparing',
    createdAt: '2020-01-01T00:00:00Z',
    onStatusChange,
  })
  hook.handleForwardAction()
  return {
    onStatusChange,
    setLoading: setters[0],
    setOptimisticStatus: setters[1],
  }
}

function startCompletion(response: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  const onStatusChange = vi.fn()
  // A fresh order would trip the ready warning if completion were a Ready action.
  // React hooks are replaced with test doubles in this lightweight harness.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const hook = useOrderStatusTransition({
    orderId: 'order-1',
    currentStatus: 'ready',
    createdAt: new Date().toISOString(),
    source: 'counter',
    deliveryType: 'self_pickup',
    onStatusChange,
  })
  hook.handleForwardAction()
  return { onStatusChange, setOptimisticStatus: setters[1], modal: hook.modal }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  setters.length = 0
})

describe('status transition response', () => {
  it('reconciles a ready request with the delivered status returned by the server', async () => {
    const { onStatusChange, setOptimisticStatus } = startTransition({
      ok: true, json: async () => ({ success: true, status: 'delivered' }),
    })
    expect(setOptimisticStatus).toHaveBeenCalledWith('ready')
    await vi.waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('order-1', 'delivered'))
    expect(setOptimisticStatus).toHaveBeenLastCalledWith('delivered')
    expect(addToast).toHaveBeenCalledWith({ type: 'success', title: 'Order marked as Delivered' })
  })

  it.each([
    ['missing status', async () => ({ success: true })],
    ['invalid status', async () => ({ status: 'bogus' })],
    ['malformed JSON', async () => { throw new SyntaxError('bad JSON') }],
  ])('falls back to the requested status for %s', async (_label, json) => {
    const { onStatusChange, setOptimisticStatus } = startTransition({ ok: true, json })
    await vi.waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('order-1', 'ready'))
    expect(setOptimisticStatus).toHaveBeenLastCalledWith('ready')
    expect(addToast).toHaveBeenCalledWith({ type: 'success', title: 'Order marked as Ready' })
  })

  it('rolls back and reports the server error on a failed response', async () => {
    const { onStatusChange, setOptimisticStatus } = startTransition({
      ok: false, status: 409, json: async () => ({ error: 'Order changed' }),
    })
    await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith({
      type: 'error', title: 'Status update failed', description: 'Order changed',
    }))
    expect(setOptimisticStatus).toHaveBeenLastCalledWith(null)
    expect(onStatusChange).not.toHaveBeenCalled()
  })

  it('treats an already-applied response as a success', async () => {
    const { onStatusChange, setOptimisticStatus } = startTransition({
      ok: true,
      json: async () => ({ success: true, status: 'ready', already: true }),
    })

    await vi.waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('order-1', 'ready'))
    expect(setOptimisticStatus).toHaveBeenLastCalledWith('ready')
    expect(addToast).toHaveBeenCalledWith({
      type: 'success',
      title: 'Order already marked as Ready',
    })
    expect(addToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error' })
    )
  })

  it('clears the optimistic status and reports a timeout when the request stalls', async () => {
    vi.useFakeTimers()
    const abortError = Object.assign(new Error('The operation was aborted.'), {
      name: 'AbortError',
    })
    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(abortError))
      })
    })

    const { onStatusChange, setLoading, setOptimisticStatus } =
      startTransition(null, hangingFetch as unknown as typeof fetch)
    expect(setOptimisticStatus).toHaveBeenCalledWith('ready')

    await vi.advanceTimersByTimeAsync(10_000)

    expect(addToast).toHaveBeenCalledWith({
      type: 'error',
      title: 'Network timeout',
      description: 'The status update timed out. Please try again.',
    })
    expect(setOptimisticStatus).toHaveBeenLastCalledWith(null)
    expect(setLoading).toHaveBeenLastCalledWith(null)
    expect(onStatusChange).not.toHaveBeenCalled()
  })

  it('sends a generated request_id with the status request', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, status: 'ready' }),
    })
    startTransition(null, fetchMock as unknown as typeof fetch)

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const init = fetchMock.mock.calls[0][1] as RequestInit
    const body = JSON.parse(init.body as string)
    expect(body.status).toBe('ready')
    expect(body.request_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
  })
})

describe('counter take-away completion', () => {
  it('completes a ready counter take-away without the ready warning', async () => {
    const { onStatusChange, setOptimisticStatus, modal } = startCompletion({
      ok: true, json: async () => ({ success: true, status: 'delivered' }),
    })
    expect(modal).toBeNull()
    expect(setOptimisticStatus).toHaveBeenCalledWith('delivered')
    await vi.waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('order-1', 'delivered'))
    expect(addToast).toHaveBeenCalledWith({ type: 'success', title: 'Order marked as Delivered' })
  })

  it('offers no completion action without the counter take-away context', () => {
    vi.stubGlobal('fetch', vi.fn())
    // React hooks are replaced with test doubles in this lightweight harness.
     
    const hook = useOrderStatusTransition({
      orderId: 'order-1',
      currentStatus: 'ready',
      createdAt: new Date().toISOString(),
    })
    expect(hook.primaryAction).toBeNull()
  })
})
