import { describe, expect, it } from 'vitest'

import { mapOrderDetailPayload } from './detail'

const order = {
  id: 'order-1',
  order_number: 'MK-001',
  status: 'paid',
  source: 'web',
  total_cents: 1250,
  subtotal_cents: 1250,
  delivery_fee_cents: 0,
  created_at: '2026-12-02T00:00:00Z',
  updated_at: null,
  delivery_address_json: null,
  customer_id: null,
  customer_name: 'Guest',
  customer_phone: null,
  driver_name: null,
  driver_phone: null,
  driver_plate_number: null,
  delivery_type: 'self_pickup',
  table_id: null,
  table_label: null,
  pax: null,
  fulfillment_type: 'immediate',
  scheduled_for: null,
  dispatch_status: null,
  order_kind: 'standard',
  approval_status: 'not_required',
  requires_manual_review: false,
  approved_total_cents: null,
  review_notes: null,
  bulk_company_name: null,
  bulk_headcount: null,
  bulk_requested_date: null,
  bulk_budget_cents: null,
  bulk_invoice_name: null,
  bulk_contact_phone: null,
  bulk_special_notes: null,
  bulk_dropoff_instructions: null,
  stripe_payment_intent_id: null,
  stripe_session_id: null,
  billplz_bill_id: null,
  lalamove_order_id: null,
  lalamove_quote_id: null,
  order_items: [],
}

describe('mapOrderDetailPayload', () => {
  it('returns null when the payload has no order', () => {
    expect(mapOrderDetailPayload(null)).toBeNull()
    expect(mapOrderDetailPayload([])).toBeNull()
    expect(mapOrderDetailPayload({ events: [] })).toBeNull()
  })

  it('normalizes missing collections and optional relations', () => {
    const mapped = mapOrderDetailPayload({ order })
    expect(mapped).not.toBeNull()
    expect(mapped?.order.order_items).toEqual([])
    expect(mapped?.events).toEqual([])
    expect(mapped?.shipment).toBeNull()
    expect(mapped?.customer).toBeNull()
    expect(mapped?.payment_claimed_by_diner).toBe(false)
  })

  it('keeps nested modifiers and the diner-claim flag', () => {
    const mapped = mapOrderDetailPayload({
      order: {
        ...order,
        order_items: [
          {
            id: 'item-1',
            order_id: 'order-1',
            menu_item_id: 'menu-1',
            menu_item_name: 'Nasi Lemak',
            menu_item_price_cents: 1250,
            quantity: 1,
            line_total_cents: 1250,
            notes: null,
            image_url: null,
            created_at: '2026-12-02T00:00:00Z',
            order_item_modifiers: [
              {
                id: 'modifier-1',
                order_item_id: 'item-1',
                modifier_id: 'addon-1',
                modifier_name: 'Extra egg',
                modifier_price_delta_cents: 150,
                created_at: '2026-12-02T00:00:00Z',
              },
            ],
          },
        ],
      },
      events: [
        {
          id: 'event-1',
          order_id: 'order-1',
          event_type: 'status_changed',
          old_value: { status: 'pending' },
          new_value: { status: 'paid' },
          actor_id: null,
          created_at: '2026-12-02T00:01:00Z',
        },
      ],
      shipment: { id: 'shipment-1', dispatch_status: 'driver_assigned' },
      customer: { id: 'customer-1', telegram_id: 'tg-1', whatsapp_id: null, auth_user_id: null },
      payment_claimed_by_diner: true,
    })

    expect(mapped?.order.order_items[0].order_item_modifiers[0].modifier_name).toBe('Extra egg')
    expect(mapped?.events).toHaveLength(1)
    expect(mapped?.shipment).toEqual({ id: 'shipment-1', dispatch_status: 'driver_assigned' })
    expect(mapped?.customer).toEqual({ id: 'customer-1', telegram_id: 'tg-1', whatsapp_id: null, auth_user_id: null })
    expect(mapped?.payment_claimed_by_diner).toBe(true)
  })

  it('only treats the boolean true as a diner claim', () => {
    expect(mapOrderDetailPayload({ order, payment_claimed_by_diner: 'true' })?.payment_claimed_by_diner).toBe(false)
    expect(mapOrderDetailPayload({ order, payment_claimed_by_diner: 1 })?.payment_claimed_by_diner).toBe(false)
  })
})
