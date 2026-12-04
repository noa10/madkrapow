import { parseOrderStatus } from '@/lib/orders/status'

export const STATUS_REQUEST_TIMEOUT_MS = 10_000

export function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16)
    const value = char === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

export interface OrderStatusRequestResult {
  ok: boolean
  httpStatus: number
  /** Canonical status returned by the server, when parseable. */
  status?: string
  /** The server reported the transition had already been applied. */
  already?: boolean
  error?: string
  timedOut: boolean
}

/**
 * POST one admin order status transition.
 *
 * Shared by the orders-list hook and the order-detail buttons so both surfaces
 * get the same 10-second timeout, generated request id and canonical-status
 * reconciliation — there is one transport for status mutations, not two.
 */
export async function postOrderStatus(
  orderId: string,
  body: Record<string, unknown>
): Promise<OrderStatusRequestResult> {
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, STATUS_REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`/api/admin/orders/${orderId}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      const err = (await response.json().catch(() => null)) as { error?: string } | null
      return {
        ok: false,
        httpStatus: response.status,
        error: err?.error || `HTTP ${response.status}`,
        timedOut,
      }
    }

    let status: string | undefined
    let already = false
    try {
      const result = (await response.json()) as {
        status?: string
        already?: boolean
      } | null
      already = result?.already === true
      const parsedStatus = parseOrderStatus(result?.status)
      if (parsedStatus !== 'unknown') status = parsedStatus
    } catch {
      // Older responses may not contain JSON; keep the requested status.
    }
    return { ok: true, httpStatus: response.status, status, already, timedOut }
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      timedOut,
      error: err instanceof Error ? err.message : 'Network error',
    }
  } finally {
    clearTimeout(timeoutId)
  }
}
