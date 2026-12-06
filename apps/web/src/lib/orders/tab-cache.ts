import { ORDER_TABS, type Order, type OrderTab } from "@/types/orders"

type CacheWithOrders = { orders: Order[] }
type CachesWithOrders = Record<OrderTab, CacheWithOrders>

/**
 * Apply `patch` to every cached copy of `orderId`, across all tabs.
 *
 * Returns a new caches object, or `null` when no cached row changed — the
 * caller can then skip the state update entirely. Untouched tabs and untouched
 * rows keep their identity, so memoized list rows skip re-rendering.
 */
export function patchOrderInTabs<C extends CachesWithOrders>(
  caches: C,
  orderId: string,
  patch: (order: Order) => Order
): C | null {
  let nextCaches: C | null = null

  for (const tab of ORDER_TABS) {
    const cache = caches[tab]
    const index = cache.orders.findIndex((order) => order.id === orderId)
    if (index === -1) continue

    const current = cache.orders[index]
    const patched = patch(current)
    // Identity check: the patch returns the same object when nothing changed.
    if (patched === current) continue

    const orders = [...cache.orders]
    orders[index] = patched
    nextCaches ??= { ...caches }
    nextCaches[tab] = { ...cache, orders } as C[OrderTab]
  }

  return nextCaches
}
