import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const state = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effect: undefined as (() => void | (() => void)) | undefined,
}))

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => {
    const index = state.index++
    if (!(index in state.values)) state.values[index] = initial
    return [
      state.values[index],
      (value: unknown) => {
        state.values[index] =
          typeof value === 'function'
            ? (value as (previous: unknown) => unknown)(state.values[index])
            : value
      },
    ]
  },
  useEffect: (effect: () => void | (() => void)) => {
    state.effect = effect
  },
}))

import { Button } from '@/components/ui/button'
import type { PrintJob } from '@/lib/printing/ack'
import {
  PRINT_JOB_POLL_INTERVAL_MS,
  PrintJobStatus,
  isPrintJobPollingActive,
  printJobTypeLabel,
} from './PrintJobStatus'

const ORDER_ID = '6a1b2c3d-4e5f-4a1b-8c2d-3e4f5a6b7c8d'
const JOB_ID = '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'

const job = (overrides: Partial<PrintJob> = {}): PrintJob => ({
  id: JOB_ID,
  order_id: ORDER_ID,
  job_type: 'kitchen_docket',
  status: 'pending',
  attempts: 0,
  available_at: new Date().toISOString(),
  locked_until: null,
  printed_at: null,
  last_error: null,
  claimed_by: null,
  claim_token: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...overrides,
})

const view = () => {
  state.index = 0
  return PrintJobStatus({ orderId: ORDER_ID })
}

const render = () => renderToStaticMarkup(view())

const runEffect = () => {
  const result = state.effect!()
  return typeof result === 'function' ? result : () => {}
}

type Deferred = (result: { ok: boolean; body: unknown }) => void
let pending: Deferred[] = []
let fetchMock: ReturnType<typeof vi.fn>

const respond = (index: number, result: { ok: boolean; body: unknown }) => {
  pending[index](result)
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

function findButton(node: unknown, label: string): { props: { onClick: () => void } } | null {
  if (node === null || typeof node !== 'object') return null
  const element = node as { type?: unknown; props?: { children?: unknown } }
  if (element.type === Button) {
    const children = element.props?.children
    const text = Array.isArray(children) ? children.join('') : children
    if (typeof text === 'string' && text.includes(label)) {
      return element as { props: { onClick: () => void } }
    }
  }
  const children = element.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const match = findButton(child, label)
      if (match) return match
    }
  } else if (children) {
    return findButton(children, label)
  }
  return null
}

describe('PrintJobStatus', () => {
  let hidden: boolean
  let listener: (() => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    state.values = []
    state.index = 0
    state.effect = undefined
    pending = []
    hidden = false
    listener = undefined
    fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          pending.push((result) =>
            resolve({ ok: result.ok, json: async () => result.body })
          )
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('document', {
      get hidden() {
        return hidden
      },
      addEventListener: (_event: string, handler: () => void) => {
        listener = handler
      },
      removeEventListener: () => {
        listener = undefined
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loads the order jobs, polls while active, and stops once terminal', async () => {
    // Nothing renders until the first response says the queue is on: the
    // queue is off by default, so a skeleton would flash and vanish.
    expect(render()).toBe('')

    const cleanup = runEffect()
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/print/jobs/status?order_id=${ORDER_ID}`,
      { cache: 'no-store' }
    )

    respond(0, {
      ok: true,
      body: { ok: true, jobs: [job({ status: 'pending', attempts: 1 })] },
    })
    await flush()

    const active = render()
    expect(active).toContain('Kitchen docket')
    expect(active).toContain('Pending')
    expect(active).toContain('Attempts: 1')

    await vi.advanceTimersByTimeAsync(PRINT_JOB_POLL_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    respond(1, { ok: true, body: { ok: true, jobs: [job({ status: 'printed', attempts: 2 })] } })
    await flush()
    expect(render()).toContain('Printed')

    await vi.advanceTimersByTimeAsync(PRINT_JOB_POLL_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it('does not poll while hidden and refreshes once when visible again', async () => {
    render()
    const cleanup = runEffect()
    respond(0, { ok: true, body: { ok: true, jobs: [job({ status: 'printing' })] } })
    await flush()

    hidden = true
    listener!()
    await vi.advanceTimersByTimeAsync(PRINT_JOB_POLL_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    hidden = false
    listener!()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    respond(1, { ok: true, body: { ok: true, jobs: [job({ status: 'printing' })] } })
    await flush()
    cleanup()
  })

  it('renders nothing and stops polling when the durable queue is disabled', async () => {
    render()
    const cleanup = runEffect()
    respond(0, { ok: true, body: { ok: true, enabled: false, jobs: [] } })
    await flush()

    expect(render()).toBe('')
    await vi.advanceTimersByTimeAsync(PRINT_JOB_POLL_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('shows a retryable error instead of an empty success card', async () => {
    render()
    const cleanup = runEffect()
    respond(0, { ok: false, body: { error: 'Failed to load print jobs' } })
    await flush()

    const tree = view()
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('Unable to load print job status')
    expect(html).toContain('Try again')
    expect(html).not.toContain('No print jobs for this order')

    const retry = findButton(tree, 'Try again')
    expect(retry).not.toBeNull()
    retry!.props.onClick()

    render()
    const cleanupRetry = runEffect()
    respond(1, { ok: true, body: { ok: true, jobs: [] } })
    await flush()
    expect(render()).toContain('No print jobs for this order')
    cleanupRetry()
    cleanup()
  })

  it('retries a failed job through the retry route and refreshes the list', async () => {
    render()
    const cleanup = runEffect()
    respond(0, {
      ok: true,
      body: {
        ok: true,
        jobs: [job({ status: 'failed', attempts: 5, last_error: 'printer offline' })],
      },
    })
    await flush()

    const tree = view()
    expect(renderToStaticMarkup(tree)).toContain('printer offline')
    const retry = findButton(tree, 'Retry')
    expect(retry).not.toBeNull()
    retry!.props.onClick()
    await flush()

    expect(fetchMock).toHaveBeenCalledWith(`/api/print/jobs/${JOB_ID}/retry`, { method: 'POST' })
    respond(1, { ok: true, body: { ok: true, job: { id: JOB_ID, status: 'pending' } } })
    await flush()

    render()
    const cleanupRetry = runEffect()
    respond(2, {
      ok: true,
      body: { ok: true, jobs: [job({ status: 'pending', attempts: 0 })] },
    })
    await flush()
    expect(render()).toContain('Pending')
    cleanupRetry()
    cleanup()
  })

  it('hides Retry when the order is cancelled', async () => {
    render()
    const cleanup = runEffect()
    respond(0, {
      ok: true,
      body: { ok: true, jobs: [job({ status: 'failed', attempts: 5, last_error: 'Order cancelled' })] },
    })
    await flush()

    state.index = 0
    const html = renderToStaticMarkup(PrintJobStatus({ orderId: ORDER_ID, canRetry: false }))
    expect(html).toContain('Failed')
    expect(html).not.toContain('Retry')
    cleanup()
  })

  it('labels job types and decides polling from active statuses', () => {
    expect(printJobTypeLabel('kitchen_docket')).toBe('Kitchen docket')
    expect(printJobTypeLabel('receipt')).toBe('Receipt')
    expect(printJobTypeLabel('grabfood_ticket')).toBe('Grab ticket')
    expect(isPrintJobPollingActive([job({ status: 'pending' })])).toBe(true)
    expect(isPrintJobPollingActive([job({ status: 'printing' })])).toBe(true)
    expect(isPrintJobPollingActive([job({ status: 'printed' }), job({ status: 'failed' })])).toBe(false)
  })
})
