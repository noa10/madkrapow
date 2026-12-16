/**
 * Source / fulfillment presentation tables for the admin order cards.
 *
 * Pure data + helpers (no React) so both `OrderCard` and any future consumer
 * share a single copy of the labels and pill colours. This replaces the
 * `SOURCE_LABELS` / `SOURCE_COLORS` tables that previously lived inline in the
 * deleted `OrderRowCard`; the colour pairs are kept verbatim.
 */

import type { Order, OrderSource } from "@/types/orders"

/** Human-readable label for every known order source. */
export const SOURCE_LABELS: Record<OrderSource, string> = {
  web: "Web",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  mobile: "Mobile",
  counter: "Counter",
  grabfood: "GrabFood",
  foodpanda: "Foodpanda",
  shopeefood: "ShopeeFood",
}

/** Dark-theme text-pill classes for every known order source. */
export const SOURCE_PILL_CLASSES: Record<OrderSource, string> = {
  web: "bg-sky-50 dark:bg-sky-500/15 text-sky-800 dark:text-sky-400 border-sky-900/20 dark:border-sky-500/30",
  telegram: "bg-blue-50 dark:bg-blue-500/15 text-blue-800 dark:text-blue-400 border-blue-900/20 dark:border-blue-500/30",
  whatsapp: "bg-feedback-success-soft dark:bg-emerald-500/15 text-feedback-success dark:text-emerald-400 border-feedback-success-border dark:border-emerald-500/30",
  mobile: "bg-violet-50 dark:bg-violet-500/15 text-violet-800 dark:text-violet-400 border-violet-900/20 dark:border-violet-500/30",
  counter: "bg-feedback-warning-soft dark:bg-amber-500/15 text-feedback-warning dark:text-amber-400 border-feedback-warning-border dark:border-amber-500/30",
  grabfood: "bg-feedback-success-soft dark:bg-green-500/15 text-feedback-success dark:text-green-400 border-feedback-success-border dark:border-green-500/30",
  foodpanda: "bg-pink-50 dark:bg-pink-500/15 text-pink-800 dark:text-pink-400 border-pink-900/20 dark:border-pink-500/30",
  shopeefood: "bg-orange-50 dark:bg-orange-500/15 text-orange-800 dark:text-orange-400 border-orange-900/20 dark:border-orange-500/30",
}

/** Label for a source, falling back to the raw wire string when unknown. */
export function getSourceLabel(source: string): string {
  return SOURCE_LABELS[source as OrderSource] ?? source
}

/** Fulfillment label: `Dine In`, `Pickup` for self-pickup, otherwise `Delivery`. */
export function getFulfillmentLabel(order: Pick<Order, "delivery_type">): string {
  if (order.delivery_type === "dine_in") return "Dine In"
  return order.delivery_type === "self_pickup" ? "Pickup" : "Delivery"
}

/**
 * Extra fulfillment context shown next to the label — table + party size for
 * dine-in orders. `null` for every other fulfillment type.
 */
export function getFulfillmentDetail(
  order: Pick<Order, "delivery_type" | "table_label" | "pax">
): string | null {
  if (order.delivery_type !== "dine_in") return null
  const table = order.table_label ? `Table ${order.table_label}` : "Dine in"
  return order.pax != null ? `${table} · ${order.pax} pax` : table
}
