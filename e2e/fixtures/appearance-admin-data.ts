import type { PrintMetrics } from '../../apps/web/src/lib/printing/health'

const date = new Date().toISOString()
const category = { id: 'preview-wok', name: 'Wok dishes', sort_order: 0, is_active: true, archived_at: null }
const dish = {
  id: 'preview-dish', name: 'Fixture basil rice', description: 'Synthetic menu item',
  category_id: category.id, price_cents: 1450, compare_at_price_cents: null,
  image_url: null, is_available: true, sort_order: 0, archived_at: null,
}
const employee = {
  id: 'preview-employee', name: 'Fixture Staff', email: 'staff@example.invalid',
  phone: null, role: 'cashier', is_active: true, created_at: date,
}
const line = {
  id: 'preview-line', order_id: 'preview-order', menu_item_id: dish.id, menu_item_name: dish.name,
  menu_item_price_cents: 1450, quantity: 1, line_total_cents: 1450,
  notes: 'Sauce separately', image_url: null, created_at: date, order_item_modifiers: [],
}
const order = {
  id: 'preview-order', order_number: 'PREVIEW-42', display_code: 'MK-042',
  source: 'counter', status: 'preparing', total_cents: 1450, subtotal_cents: 1450,
  delivery_fee_cents: 0, discount_cents: 0, delivery_type: 'self_pickup',
  fulfillment_type: 'asap', scheduled_for: null, order_kind: 'standard',
  dispatch_status: null, approval_status: 'not_required', requires_manual_review: false,
  payment_method: 'cash', notes: 'Fixture order note', customer_name: null, customer_phone: null,
  delivery_address_json: null, bulk_company_name: null, customer_id: null,
  created_at: date, updated_at: date, item_count: 1, order_items: [line],
}
const table = {
  id: 'preview-table', label: 'Fixture T1', zone: 'Preview room', seats: 4,
  is_active: true, sort_order: 0, qr_token: 'synthetic-table-no-real-token',
}
const promo = {
  id: 'preview-promo', code: 'FIXTURE10', description: 'Fixture offer',
  discount_type: 'percentage', discount_value: 10, min_order_cents: null,
  max_uses: null, uses_count: 0, usage_count: 0, starts_at: null, expires_at: null,
  is_active: true, created_at: date, applies_to: 'all', applicable_items: [],
}
const states = { error: 'error', empty: 'empty', loading: 'loading' } as const
export type FixtureState = keyof typeof states | 'populated'
export function fixtureState(url: URL): FixtureState {
  const state = url.searchParams.get('fixture')
  return state && Object.hasOwn(states, state) ? state as keyof typeof states : 'populated'
}
export function fixtureRows(name: string, variant: FixtureState): Record<string, unknown>[] {
  if (variant !== 'populated') return []
  switch (name) {
    case 'categories': return [category]
    case 'menu_items': return [dish]
    case 'channel_products': return [{ id: 'preview-mapping', channel: 'grabfood', external_item_id: 'fixture-channel-item', external_name: 'Fixture menu mapping', price_cents: 1450, is_available: false, snooze_till: null, menu_items: dish }]
    case 'employees': return [employee]
    case 'orders': return [order]
    case 'order_items': return [line]
    case 'restaurant_tables': return [table]
    case 'promo_codes': return [promo]
    default: return []
  }
}

export function fixtureOrderDetail() {
  return { order, events: [], shipment: null, customer: null, payment_claimed_by_diner: false }
}

export function fixtureReadApi(pathname: string, variant: FixtureState) {
  const populated = variant === 'populated'
  const rows = (name: string) => fixtureRows(name, variant)
  const totals = { order_count: populated ? 1 : 0, revenue_cents: populated ? 1450 : 0 }
  const dateKey = date.slice(0, 10)
  const metrics: PrintMetrics = {
    since: date, generated_at: date, jobs: { pending: 1, printing: 0, printed: 5, failed: 1 },
    events: { claimed: 6, printed: 5, ack_failed: 1, lease_expired: 0, retried: 0 },
    oldest_pending_age_seconds: 58, stuck_leases: 0,
  }
  switch (pathname) {
    case '/api/admin/analytics': return {
      range: { from: dateKey, to: dateKey },
      pulse: { ...totals, avg_order_cents: totals.revenue_cents, delivery_count: 0, pickup_count: totals.order_count, dine_in_count: 0 },
      totals, trends: populated ? [{ order_date: dateKey, ...totals }] : [], top_items: [],
      items_sold: totals.order_count, sources: populated ? [{ source: 'counter', order_count: 1 }] : [],
    }
    case '/api/admin/sales-reports': return {
      orders: populated ? [{ ...order, report_amount_cents: 1450, report_payment_method: 'cash', report_paid_at: date, report_date_estimated: false }] : [],
      orderItems: rows('order_items'), categories: rows('categories'), menuItems: rows('menu_items'),
    }
    case '/api/admin/employees': return { data: rows('employees') }
    case '/api/admin/print/metrics': return { ok: true, enabled: populated, metrics: populated ? metrics : null }
    case '/api/admin/bot-settings': return { telegramBotEnabled: false, whatsappBotEnabled: false, telegramKitchenGroupChatId: null, deliveryGeofenceJson: null }
    case '/api/admin/fulfilment-settings': return { pickup_enabled: true, delivery_enabled: false }
    case '/api/admin/notice-settings': return { settings: { enabled: false, text: 'Fixture notice', speedSeconds: 20, bgColor: '#C51F42', textColor: '#FFFFFF' } }
    case '/api/admin/print-settings': return { receipt_store_name: 'Fixture Store', receipt_footer: 'Preview only', receipt_paper_width: '80', auto_print_enabled: false }
    case '/api/admin/operating-hours': return { hours: { monday: { open: '10:00', close: '21:00', closed: false } }, source: 'store_settings', sync: null }
    case '/api/integrations/grabfood/menu/price': return { price_cents: null }
    case '/api/integrations/grabfood/store/pause': return { is_opened: true }
    case '/api/print/jobs/status': return { ok: true, enabled: true, jobs: [] }
    default: return undefined
  }
}
