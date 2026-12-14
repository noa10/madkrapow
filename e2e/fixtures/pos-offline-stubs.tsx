import type { AnchorHTMLAttributes, ImgHTMLAttributes } from 'react'

export function Link(props: AnchorHTMLAttributes<HTMLAnchorElement>) { return <a {...props} /> }
export function FixtureImage({ alt, src }: ImgHTMLAttributes<HTMLImageElement>) {
  return <span aria-label={alt} data-fixture-image={src} />
}
const originUser = { id: '00000000-0000-4000-8000-000000000123', app_metadata: { role: 'cashier' } }

// A deterministic authenticated user on this browser. Supabase/table data are
// stubbed, but the browser's real IndexedDB and service worker are not.
const user = () => localStorage.getItem('test-staff') === 'other'
  ? { ...originUser, id: '00000000-0000-4000-8000-000000000987' } : originUser
const entities: Record<string, unknown[]> = {
  categories: [{ id: 'mains', name: 'Main dishes', sort_order: 1 }],
  menu_items: [{
    id: '00000000-0000-4000-8000-000000000111', name: 'Fixture Chicken',
    is_available: true, category_id: 'mains', sort_order: 1,
    price_cents: 1250, image_url: null, description: null,
  }],
  menu_item_modifier_groups: [{
    menu_item_id: '00000000-0000-4000-8000-000000000111', modifier_group_id: 'group-required', is_required: true,
  }],
  modifier_groups: [{
    id: 'group-required', name: 'Egg option', description: null, min_selections: 1, max_selections: 1, sort_order: 1,
  }],
  modifiers: [{
    id: '00000000-0000-4000-8000-000000000222', modifier_group_id: 'group-required', name: 'Extra egg',
    price_delta_cents: 150, is_default: false, is_available: true, sort_order: 1,
  }],
  restaurant_tables: [{
    id: '00000000-0000-4000-8000-000000000333', label: 'T1', seats: 4,
    zone: null, is_active: true, sort_order: 1,
  }, {
    id: '00000000-0000-4000-8000-000000000444', label: 'T2', seats: 6,
    zone: null, is_active: true, sort_order: 2,
  }],
  orders: [{
    id: 'table-round', display_code: 'FIX-02', status: 'paid', total_cents: 1400,
    created_at: '2026-12-14T08:00:00.000Z', pax: 4, delivery_type: 'dine_in',
    table_id: '00000000-0000-4000-8000-000000000444', source: 'counter',
    notes: 'Serve together', order_items: [{
      id: 'dish', menu_item_name: 'Fixture Chicken', quantity: 1, line_total_cents: 1400, notes: 'Less rice',
    }],
  }],
}
class Query {
  private skip = false
  constructor(private name: string) {}
  select() { return this }
  eq(column: string, value: string) {
    if (this.name === 'orders' && column === 'delivery_type' && value !== 'dine_in') this.skip = true
    return this
  }
  is() { return this }
  order() { return this }
  in() { return this }
  then<T>(apply: (response: { data: unknown[]; error: null }) => T) {
    return Promise.resolve({ data: this.skip ? [] : entities[this.name] ?? [], error: null }).then(apply)
  }
}
const channel = {
  on: () => channel,
  subscribe: () => channel,
}
export function getBrowserClient() {
  return {
    auth: {
      async getUser() {
        if (!navigator.onLine) throw new TypeError('Network unavailable')
        return { data: { user: user() }, error: null }
      },
      async getSession() { return { data: { session: { user: user() } }, error: null } },
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } } },
    },
    from: (name: string) => new Query(name),
    channel: () => channel,
    removeChannel: () => {},
  }
}
