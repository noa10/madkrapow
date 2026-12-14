/**
 * Shared types for the dine-in POS module (merchant table board + table QR).
 *
 * Kept framework-free so the same shapes can back route handlers, client
 * components and pure unit tests. Money is always integer cents.
 */

/** How a POS sale is fulfilled. Take-away reuses the existing pickup path. */
export type PosOrderType = 'dine_in' | 'take_away'

/**
 * A physical table row as the POS needs it.
 *
 * Deliberately excludes `qr_token`: the token is the capability for
 * `/t/<token>`, and cashiers/kitchen can read this table through RLS. Only the
 * admin tables surface, which is admin/manager-only, selects the token.
 */
export interface RestaurantTable {
  id: string
  label: string
  zone: string | null
  seats: number
  is_active: boolean
  sort_order: number
}

/** A table plus its QR capability token — `/admin/tables` only. */
export interface TableWithToken extends RestaurantTable {
  qr_token: string
}

/** Safe table fields rendered on the public table-QR ordering page. */
export interface PublicTable {
  id: string
  token: string
  label: string
  zone: string | null
  seats: number
}

/** Statuses that keep a dine-in table occupied. Mirrors the open-order index. */
export const OPEN_DINE_IN_STATUSES = [
  'pending',
  'paid',
  'accepted',
  'preparing',
  'ready',
] as const

export type OpenDineInStatus = (typeof OPEN_DINE_IN_STATUSES)[number]

/** One add-on on an embedded order item (table-card details). */
export interface PosOrderItemModifier {
  modifier_name: string
  modifier_price_delta_cents: number
}

/** A dish on an open POS order, embedded in the open-orders query. */
export interface PosOrderItem {
  id: string
  menu_item_name: string
  quantity: number
  line_total_cents: number
  notes: string | null
  order_item_modifiers: PosOrderItemModifier[] | null
}

/** The subset of an order the POS table board needs. */
export interface PosOpenOrder {
  id: string
  display_code: string | null
  status: string
  total_cents: number
  created_at: string
  customer_name: string | null
  pax: number | null
  table_id: string | null
  table_label: string | null
  /** `dine_in` or `self_pickup` (pending counter take-away). */
  delivery_type?: string | null
  source?: string | null
  /** Whole-order instructions on the expanded dine-in ticket. */
  notes?: string | null
  /** Dishes on the ticket, newest fetch from the embedded select. */
  items?: PosOrderItem[] | null
}

/**
 * What a cashier is collecting: one take-away ticket or every unpaid order at
 * a table. The table UI groups the money; the ledger stays per order.
 */
export interface PosSettleTarget {
  kind: 'order' | 'table'
  /** Order id for `order`, table id for `table`. */
  id: string
  label: string
  context: string
  amountCents: number
  orderCount: number
  /**
   * Exactly which tickets the cashier is confirming. The table settle RPC
   * rejects the call when the live pending set differs, so a round added while
   * the modal is open can never be charged unseen.
   */
  orderIds: string[]
}

/**
 * Why a table cannot close. Only an unsettled bill blocks closing: the POS has
 * no control that moves an order through the kitchen, so requiring `ready`
 * stranded every pay-now table at `paid` with no way to finish (see migration
 * 061).
 */
export type TableCloseBlockReason = 'empty' | 'unpaid'

/** Derived view of one table plus its open orders. */
export interface TableSummary {
  table: RestaurantTable
  orders: PosOpenOrder[]
  isOccupied: boolean
  openOrderCount: number
  totalCents: number
  pax: number | null
  hasUnpaid: boolean
  canClose: boolean
  closeBlockReason: TableCloseBlockReason | null
  oldestCreatedAt: string | null
  /**
   * Paid tickets the kitchen has not marked `ready`. Closing completes them
   * (`reason: 'table_closed'`), so the confirm dialog warns about them.
   */
  kitchenActiveOrderCount: number
}

export interface TableOrderSuccess {
  order_id: string
  order_number: string
  display_code: string | null
  total_cents: number
  table_label: string
  /**
   * Nullable: a duplicate/idempotent create returns the stored row, and
   * `orders.pax` is nullable.
   */
  pax: number | null
  /**
   * The order's real status at create time. `pending` for a new order, `paid`
   * when a retried create returns an order the diner has already claimed, and
   * `cancelled` if staff cancelled it in between. Typed as `string` because it
   * is parsed from JSON: the success screen must treat an unrecognised value
   * as not-paid rather than trust the shape.
   */
  status: string
  paid_at?: string | null
  /**
   * The method the money actually moved with, when the server knows it.
   *
   * `qr_pay` is the diner's own claim; `cash` (or a gateway) means a staff
   * member settled the bill. The success screen must show the recorded method
   * instead of assuming a QR payment — see `tablePaymentTone`.
   */
  payment_method?: string | null
  /**
   * True when the server matched this order on an existing idempotency key
   * instead of creating a new one: the order was already placed, so a cart
   * that no longer matches it was never sent.
   */
  duplicate?: boolean
  /**
   * True when the order was already paid before this diner's claim — by a
   * cashier, or by an earlier claim whose response was lost.
   */
  already_paid?: boolean
}

/**
 * The live state of a table order (`POST /api/public/table-orders/[id]/status`).
 *
 * The diner's screen must never trust its own snapshot: a claim whose response
 * was lost leaves the phone believing the order is still pending, and paying
 * again costs the diner real money.
 */
export interface TableOrderStatus {
  order_id: string
  /** The order's real status, straight from the database. */
  status: string
  total_cents: number
  /** The recorded payment method, or null when nothing has been paid. */
  payment_method: string | null
  paid_at: string | null
  /** True when a succeeded payment row exists for this order. */
  payment_recorded: boolean
}

/**
 * Result of the diner's "I've paid" claim (`POST .../[id]/pay`).
 *
 * `status` is the order's real status: a retry can return an order that has
 * already advanced through the kitchen. `payment_method` may be `cash` when a
 * cashier settled the bill between the diner's scan and their tap, so the
 * success screen must show the recorded method rather than assume `qr_pay`.
 */
export interface TablePaymentClaim {
  ok: true
  order_id: string
  status: string
  amount_cents: number
  payment_method: string | null
  paid_at: string | null
  already_paid: boolean
}
