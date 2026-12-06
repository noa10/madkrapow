"use client"

import { useEffect } from "react"
import { getBrowserClient } from "@/lib/supabase/client"
import { useAdminOrdersStore } from "@/stores/adminOrdersStore"
import type { Order, OrderTab } from "@/types/orders"
import { ADMIN_TAB_FILTERS } from "@/lib/orders/tab-filters"
import {
  ADMIN_ORDER_LIST_SELECT,
  withOrderItemCount,
  type AdminOrderListRow,
} from "@/lib/admin/order-select"

function withItemCount(rows: AdminOrderListRow[]): Order[] {
  return rows.map(withOrderItemCount)
}

export function useOrderTabQuery(tab: OrderTab) {
  const dateRange = useAdminOrdersStore((s) => s.dateRange)
  const refetchTrigger = useAdminOrdersStore((s) => s.caches[tab].refetchTrigger)
  const sourceFilter = useAdminOrdersStore((s) => s.sourceFilter)
  const setTabLoading = useAdminOrdersStore((s) => s.setTabLoading)
  const setTabOrders = useAdminOrdersStore((s) => s.setTabOrders)
  const setTabError = useAdminOrdersStore((s) => s.setTabError)

  useEffect(() => {
    let cancelled = false
    const supabase = getBrowserClient()

    const fetchTabOrders = async () => {
      // Only the first load of a tab shows the skeleton. A realtime
      // invalidation, a poll or a status change re-fetches in the background
      // while the cached rows stay on screen — flipping `isLoading` here used
      // to swap the whole list for <TabSkeleton /> on every order event.
      //
      // Gated on `hasLoaded`, not `orders.length`: a tab that legitimately has
      // no orders yet has still loaded, and used to flash the skeleton on
      // every refetch.
      const hasLoaded = useAdminOrdersStore.getState().caches[tab].hasLoaded
      if (!hasLoaded) setTabLoading(tab, true)

      try {
        let orders: Order[] = []

        const applySourceFilter = (query: any) => {
          if (sourceFilter !== "all") {
            return query.eq("source", sourceFilter)
          }
          return query
        }

        const filter = ADMIN_TAB_FILTERS[tab]

        if (filter.kind === "statuses") {
          let query = supabase
            .from("orders")
            .select(ADMIN_ORDER_LIST_SELECT)
            .in("status", [...filter.statuses])
            .eq("fulfillment_type", filter.fulfillmentType)
            .order("created_at", { ascending: false })
            .limit(200)
          query = applySourceFilter(query)
          const { data, error } = await query

          if (error) throw error
          orders = withItemCount((data ?? []) as AdminOrderListRow[])
        } else if (filter.kind === "bulk-or-scheduled") {
          const [bulkRes, scheduledRes] = await Promise.all([
            applySourceFilter(
              supabase
                .from("orders")
                .select(ADMIN_ORDER_LIST_SELECT)
                .in("order_kind", [...filter.orderKinds])
                .order("created_at", { ascending: false })
                .limit(200)
            ),
            applySourceFilter(
              supabase
                .from("orders")
                .select(ADMIN_ORDER_LIST_SELECT)
                .eq("fulfillment_type", filter.fulfillmentType)
                .order("created_at", { ascending: false })
                .limit(200)
            ),
          ])

          if (bulkRes.error) throw bulkRes.error
          if (scheduledRes.error) throw scheduledRes.error

          const merged = new Map<string, Order>()
          for (const o of withItemCount([
            ...(bulkRes.data ?? []),
            ...(scheduledRes.data ?? []),
          ] as AdminOrderListRow[])) {
            merged.set(o.id, o)
          }

          orders = Array.from(merged.values())
            .filter((o) => !(filter.excludeStatuses as readonly string[]).includes(o.status))
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
            .slice(0, 200)
        } else if (filter.kind === "history") {
          const { start, end } = dateRange
          if (!start || !end) {
            orders = []
          } else {
            let query = supabase
              .from("orders")
              .select(ADMIN_ORDER_LIST_SELECT)
              .in("status", [...filter.statuses])
              .gte("created_at", start)
              .lte("created_at", end)
              .order("created_at", { ascending: false })
              .limit(200)
            query = applySourceFilter(query)
            const { data, error } = await query

            if (error) throw error
            orders = withItemCount((data ?? []) as AdminOrderListRow[])
          }
        }

        if (!cancelled) {
          setTabOrders(tab, orders)
        }
      } catch (err) {
        if (!cancelled) {
          setTabError(tab, err instanceof Error ? err : new Error(String(err)))
        }
      }
    }

    fetchTabOrders()

    return () => {
      cancelled = true
    }
    // Zustand setters are stable references; including them causes unnecessary re-subscriptions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, dateRange.start, dateRange.end, refetchTrigger, sourceFilter])
}
