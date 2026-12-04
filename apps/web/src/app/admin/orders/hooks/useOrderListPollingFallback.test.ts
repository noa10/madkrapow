import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  effect: undefined as (() => void | (() => void)) | undefined,
}))

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (effect: () => void | (() => void)) => {
    state.effect = effect
  },
}))

const invalidateAllTabs = vi.fn()
vi.mock('@/stores/adminOrdersStore', () => ({
  useAdminOrdersStore: {
    getState: () => ({ invalidateAllTabs }),
  },
}))

import {
  CONNECTED_POLL_INTERVAL_MS,
  DISCONNECTED_POLL_INTERVAL_MS,
  orderListPollIntervalMs,
  useOrderListPollingFallback,
} from './useOrderListPollingFallback'

const usePollingFallbackHarness = (realtimeConnected: boolean) => {
  useOrderListPollingFallback(realtimeConnected)
  const result = state.effect!()
  return typeof result === 'function' ? result : () => {}
}

describe('useOrderListPollingFallback', () => {
  let hidden: boolean
  let listener: (() => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    invalidateAllTabs.mockReset()
    state.effect = undefined
    hidden = false
    listener = undefined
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

  it('uses 30s while disconnected and 60s while connected', () => {
    expect(orderListPollIntervalMs(false)).toBe(DISCONNECTED_POLL_INTERVAL_MS)
    expect(orderListPollIntervalMs(true)).toBe(CONNECTED_POLL_INTERVAL_MS)
    expect(DISCONNECTED_POLL_INTERVAL_MS).toBe(30_000)
    expect(CONNECTED_POLL_INTERVAL_MS).toBe(60_000)
  })

  it('invalidates all tabs every 30 seconds while realtime is disconnected', async () => {
    const cleanup = usePollingFallbackHarness(false)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(invalidateAllTabs).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(invalidateAllTabs).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(DISCONNECTED_POLL_INTERVAL_MS)
    expect(invalidateAllTabs).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it('still refreshes every 60 seconds while realtime is connected', async () => {
    const cleanup = usePollingFallbackHarness(true)

    await vi.advanceTimersByTimeAsync(59_999)
    expect(invalidateAllTabs).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(invalidateAllTabs).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('pauses while hidden and refreshes once on return', async () => {
    const cleanup = usePollingFallbackHarness(false)
    hidden = true
    listener!()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(invalidateAllTabs).not.toHaveBeenCalled()

    hidden = false
    listener!()
    expect(invalidateAllTabs).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(DISCONNECTED_POLL_INTERVAL_MS)
    expect(invalidateAllTabs).toHaveBeenCalledTimes(2)
    cleanup()
  })
})
