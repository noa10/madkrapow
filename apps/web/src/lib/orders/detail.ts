import type { OrderSource } from "@/types/orders"

export interface OrderDetailModifier {
  id: string
  order_item_id: string
  modifier_id: string | null
  modifier_name: string
  modifier_price_delta_cents: number
  created_at: string
}

export interface OrderDetailItem {
  id: string
  order_id: string
  menu_item_id: string
  menu_item_name: string
  menu_item_price_cents: number
  quantity: number
  line_total_cents: number
  notes: string | null
  image_url: string | null
  created_at: string
  order_item_modifiers: OrderDetailModifier[]
}

export interface OrderDetailChannelOrder {
  channel: string
  external_order_number: string | null
}

export interface OrderDetailOrder {
  id: string
  order_number: string
  display_code?: string | null
  channel_orders?: OrderDetailChannelOrder[] | null
  status: string
  kitchen_status?: 'paid' | 'preparing' | 'ready' | null
  source: OrderSource
  total_cents: number
  subtotal_cents: number
  delivery_fee_cents: number
  discount_cents?: number | null
  created_at: string
  updated_at: string | null
  delivery_address_json: Record<string, unknown> | null
  customer_id: string | null
  customer_name: string | null
  customer_phone: string | null
  driver_name: string | null
  driver_phone: string | null
  driver_plate_number: string | null
  delivery_type: string
  table_id: string | null
  table_label: string | null
  pax: number | null
  fulfillment_type: string
  scheduled_for: string | null
  dispatch_status: string | null
  order_kind: string
  approval_status: string
  requires_manual_review: boolean
  approved_total_cents: number | null
  review_notes: string | null
  bulk_company_name: string | null
  bulk_headcount: number | null
  bulk_requested_date: string | null
  bulk_budget_cents: number | null
  bulk_invoice_name: string | null
  bulk_contact_phone: string | null
  bulk_special_notes: string | null
  bulk_dropoff_instructions: string | null
  stripe_payment_intent_id: string | null
  stripe_session_id: string | null
  billplz_bill_id: string | null
  lalamove_order_id: string | null
  lalamove_quote_id: string | null
  payment_method?: string | null
  order_items: OrderDetailItem[]
}

export interface OrderDetailEvent {
  id: string
  order_id: string
  event_type: string
  old_value: Record<string, unknown> | null
  new_value: Record<string, unknown> | null
  actor_id?: string | null
  created_at: string
}

export interface OrderDetailShipment {
  id: string
  order_id?: string
  lalamove_order_id: string | null
  dispatch_status: string
  share_link: string | null
  service_type: string
  driver_name: string | null
  driver_phone: string | null
  driver_plate: string | null
  driver_photo_url: string | null
  driver_latitude: number | null
  driver_longitude: number | null
  driver_location_updated_at: string | null
  quoted_fee_cents: number | null
  actual_fee_cents: number | null
  created_at: string
  completed_at: string | null
  cancelled_at: string | null
  quotation_id: string | null
  stop_ids?: { pickup: string; dropoff: string } | null
}

export interface OrderDetailCustomer {
  id: string
  telegram_id: string | null
  whatsapp_id: string | null
  auth_user_id: string | null
}

export interface OrderDetailPayload {
  order: OrderDetailOrder
  events: OrderDetailEvent[]
  shipment: OrderDetailShipment | null
  customer: OrderDetailCustomer | null
  payment_claimed_by_diner: boolean
}

export function mapOrderDetailPayload(raw: unknown): OrderDetailPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const payload = raw as Record<string, unknown>
  const order = payload.order
  if (!order || typeof order !== "object" || Array.isArray(order)) return null

  const orderRecord = order as Record<string, unknown>
  return {
    order: {
      ...(orderRecord as unknown as OrderDetailOrder),
      order_items: Array.isArray(orderRecord.order_items)
        ? (orderRecord.order_items as OrderDetailItem[])
        : [],
    },
    events: Array.isArray(payload.events) ? (payload.events as OrderDetailEvent[]) : [],
    shipment: (payload.shipment as OrderDetailShipment | null | undefined) ?? null,
    customer: (payload.customer as OrderDetailCustomer | null | undefined) ?? null,
    payment_claimed_by_diner: payload.payment_claimed_by_diner === true,
  }
}
