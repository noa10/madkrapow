import { parseOrderStatus } from '@/lib/orders/status'

/** Conservative UTF-16 bounds for plain Telegram message and button labels. */
export function telegramClip(value: string, maximum: number): string {
  if (value.length <= maximum) return value
  const clipped = value.slice(0, maximum - 1).replace(/[\uD800-\uDBFF]$/, '')
  return clipped.trimEnd() + '…'
}

export function telegramPage<T>(items: readonly T[], rawPage?: string, pageSize = 8) {
  const pages = Math.max(1, Math.ceil(items.length / pageSize))
  const index = rawPage && /^\d{1,6}$/.test(rawPage) ? Math.min(Number(rawPage), pages - 1) : 0
  return { items: items.slice(index * pageSize, (index + 1) * pageSize), index, pages, start: index * pageSize }
}

export function pickupOrderCode(displayCode: unknown, orderNumber: string): string {
  return typeof displayCode === 'string' && displayCode.trim() ? displayCode.trim() : orderNumber
}

export function pickupStatusLabel(status: unknown): string {
  switch (parseOrderStatus(status)) {
    case 'pending': return 'Awaiting payment'
    case 'paid': return 'Payment received'
    case 'accepted': return 'Accepted'
    case 'preparing': return 'Preparing'
    case 'ready': return 'Ready for pickup'
    case 'picked_up':
    case 'delivered': return 'Collected'
    case 'cancelled': return 'Cancelled'
    default: return 'Status unavailable'
  }
}

export function pickupEstimate(minutes?: number | null): string | null {
  return typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes > 0
    ? `Estimated preparation: about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} after payment.`
    : null
}
