import { create } from "zustand"
import { ORDER_TABS, type Order, type OrderTab, type DateRange } from "@/types/orders"
import { patchOrderInTabs } from "@/lib/orders/tab-cache"

export type DateFilterValue = "today" | "weekly" | "monthly" | "custom"

export interface CustomDateRange {
  start: string
  end: string
}

export type SourceFilterValue = "all" | import("@/types/orders").OrderSource

interface TabCache {
  orders: Order[]
  /**
   * True once this tab has completed a fetch, even an empty one. Distinguishes
   * "never loaded" (show the skeleton) from "loaded, no orders" (show the empty
   * state) so an empty tab does not flash the skeleton on every refetch.
   */
  hasLoaded: boolean
  isLoading: boolean
  error: Error | null
  lastFetchedAt: number
  refetchTrigger: number
}

type TabCaches = Record<OrderTab, TabCache>

interface AdminOrdersState {
  activeTab: OrderTab
  caches: TabCaches
  dateRange: DateRange
  activeDateFilter: DateFilterValue
  customDateRange: CustomDateRange
  orderTabAssignments: Map<string, OrderTab[]>
  sourceFilter: SourceFilterValue
}

interface AdminOrdersActions {
  setActiveTab: (tab: OrderTab) => void
  setTabOrders: (tab: OrderTab, orders: Order[]) => void
  setTabLoading: (tab: OrderTab, loading: boolean) => void
  setTabError: (tab: OrderTab, error: Error | null) => void
  invalidateTab: (tab: OrderTab) => void
  invalidateAllTabs: () => void
  applyOrderStatus: (orderId: string, status: string) => void
  setDateRange: (range: DateRange) => void
  setActiveDateFilter: (filter: DateFilterValue) => void
  setCustomDateRange: (range: CustomDateRange) => void
  setOrderTabAssignments: (assignments: Map<string, OrderTab[]>) => void
  setSourceFilter: (source: SourceFilterValue) => void
}

const initialTabCache = (): TabCache => ({
  orders: [],
  hasLoaded: false,
  isLoading: false,
  error: null,
  lastFetchedAt: 0,
  refetchTrigger: 0,
})

const initialCaches = (): TabCaches => ({
  preparing: initialTabCache(),
  ready: initialTabCache(),
  upcoming: initialTabCache(),
  history: initialTabCache(),
})

export const useAdminOrdersStore = create<AdminOrdersState & AdminOrdersActions>()((set) => ({
  activeTab: "preparing",
  caches: initialCaches(),
  dateRange: { start: "", end: "" },
  activeDateFilter: "today",
  customDateRange: { start: "", end: "" },
  orderTabAssignments: new Map(),
  sourceFilter: "all",

  setActiveTab: (tab) => set({ activeTab: tab }),

  setTabOrders: (tab, orders) =>
    set((state) => ({
      caches: {
        ...state.caches,
        [tab]: {
          ...state.caches[tab],
          orders,
          hasLoaded: true,
          isLoading: false,
          error: null,
          lastFetchedAt: Date.now(),
        },
      },
    })),

  setTabLoading: (tab, loading) =>
    set((state) => ({
      caches: {
        ...state.caches,
        [tab]: {
          ...state.caches[tab],
          isLoading: loading,
        },
      },
    })),

  setTabError: (tab, error) =>
    set((state) => ({
      caches: {
        ...state.caches,
        [tab]: {
          ...state.caches[tab],
          isLoading: false,
          error,
        },
      },
    })),

  invalidateTab: (tab) =>
    set((state) => ({
      caches: {
        ...state.caches,
        [tab]: {
          ...state.caches[tab],
          lastFetchedAt: 0,
          refetchTrigger: state.caches[tab].refetchTrigger + 1,
        },
      },
    })),

  invalidateAllTabs: () =>
    set((state) => {
      const caches = { ...state.caches }
      for (const tab of ORDER_TABS) {
        caches[tab] = {
          ...caches[tab],
          lastFetchedAt: 0,
          refetchTrigger: caches[tab].refetchTrigger + 1,
        }
      }
      return { caches }
    }),

  /**
   * Write a just-saved status into every cached copy of the order.
   *
   * The status route already told us the new status, so the card can settle
   * without a round trip. This only patches the row in place — tab membership
   * is left to the realtime feed, which knows when an order has moved from
   * Preparing to Ready and invalidates that tab.
   */
  applyOrderStatus: (orderId, status) =>
    set((state) => {
      const caches = patchOrderInTabs(state.caches, orderId, (order) =>
        order.status === status ? order : { ...order, status }
      )
      return caches ? { caches } : state
    }),

  setDateRange: (range) => set({ dateRange: range }),
  setActiveDateFilter: (filter) => set({ activeDateFilter: filter }),
  setCustomDateRange: (range) => set({ customDateRange: range }),

  setOrderTabAssignments: (assignments) => set({ orderTabAssignments: assignments }),
  setSourceFilter: (sourceFilter) => set({ sourceFilter }),
}))
