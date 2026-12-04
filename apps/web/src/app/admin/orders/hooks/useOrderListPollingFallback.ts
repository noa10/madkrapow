'use client'

import { useEffect } from 'react'
import { useAdminOrdersStore } from '@/stores/adminOrdersStore'

export const DISCONNECTED_POLL_INTERVAL_MS = 30_000
export const CONNECTED_POLL_INTERVAL_MS = 60_000

export function orderListPollIntervalMs(realtimeConnected: boolean): number {
  return realtimeConnected ? CONNECTED_POLL_INTERVAL_MS : DISCONNECTED_POLL_INTERVAL_MS
}

/**
 * Visible-tab polling fallback for the admin order list.
 *
 * Realtime is the primary path; this only refetches the tabs so a dropped
 * websocket cannot leave the list stale indefinitely. While realtime is down
 * the cadence is 30s, and even while connected a 60s sweep recovers events
 * missed during a reconnect. Hidden tabs never poll; returning to the tab
 * refreshes once immediately.
 */
export function useOrderListPollingFallback(realtimeConnected: boolean) {
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null

    const refreshVisibleTabs = () => {
      if (document.hidden) return
      useAdminOrdersStore.getState().invalidateAllTabs()
    }

    const stopPolling = () => {
      if (interval !== null) {
        clearInterval(interval)
        interval = null
      }
    }

    const startPolling = () => {
      if (interval !== null || document.hidden) return
      interval = setInterval(refreshVisibleTabs, orderListPollIntervalMs(realtimeConnected))
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopPolling()
        return
      }
      refreshVisibleTabs()
      startPolling()
    }

    startPolling()
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [realtimeConnected])
}
