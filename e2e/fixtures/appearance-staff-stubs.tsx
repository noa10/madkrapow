import { forwardRef, type AnchorHTMLAttributes, type ImgHTMLAttributes } from 'react'
import type { KitchenItem } from '../../apps/web/src/app/admin/kitchen/hooks/useKitchenOrderItems'
import type { PosCategory, PosMenuItem } from '../../apps/web/src/app/pos/hooks/usePosData'
import type { AdminOrder } from '../../apps/web/src/hooks/useKitchenOrders'
import type { PosOpenOrder, RestaurantTable } from '../../apps/web/src/lib/pos/types'

// These replacements are bundled only into the Playwright preview. They expose
// no provider clients and cannot record a transaction or produce a print.
function unavailable(): never {
  throw new Error('Live integrations are disabled in the staff appearance fixture')
}
const noop = () => {}
const localClient = Object.freeze({})

export const FixtureLink = forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement>>(
  (props, ref) => <a {...props} ref={ref} />,
)
FixtureLink.displayName = 'FixtureLink'

export function FixtureImage({ fill, className, alt = '', ...props }: ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- stand-in for next/image in the isolated browser fixture
    <img {...props} alt={alt} className={fill ? 'absolute inset-0 h-full w-full ' + (className ?? '') : className} />
  )
}

export const usePathname = () => window.location.pathname
export const useRouter = () => ({ push: unavailable, replace: unavailable, refresh: unavailable })
export const getBrowserClient = () => localClient

const kitchenAuth = { user: null, role: 'kitchen' }
export const getCachedAdminAuth = () => kitchenAuth
export async function getAdminAuth() { return kitchenAuth }
export function subscribeAdminAuth() { return noop }
export function useRoleGuard(roles: string[]) {
  return { hasAccess: roles.includes('kitchen'), isLoading: false }
}

const categories: PosCategory[] = [
  { id: 'wok', name: 'From the wok', sort_order: 1 },
  { id: 'sides', name: 'Sides and drinks', sort_order: 2 },
]

const items: PosMenuItem[] = [
  ['basil', 'Basil Chicken Rice', 'Wok-fired basil, garlic and chilli with jasmine rice.', 1450, 'wok', '/hero-wok-kra-pao.jpg'],
  ['beef', 'Basil Beef Rice', 'Sliced beef, fragrant basil and a crispy egg.', 1850, 'wok', '/preview-art/wok.svg'],
  ['tofu', 'Crispy Tofu Rice', 'Golden tofu with chilli, Thai basil and jasmine rice.', 1350, 'wok', '/preview-art/tofu.svg'],
  ['egg', 'Fried Egg', 'Crisp edges and a soft centre.', 250, 'sides', '/preview-art/egg.svg'],
  ['tea', 'Thai Milk Tea', 'Black tea over ice with a creamy finish.', 650, 'sides', '/preview-art/tea.svg'],
  ['lime', 'Lime Cooler', 'Fresh lime over ice.', 550, 'sides', '/preview-art/lime.svg'],
].map(([id, name, description, price, category, image], index) => ({
  id: String(id),
  name: String(name),
  description: String(description),
  image_url: String(image),
  price_cents: Number(price),
  is_available: true,
  category_id: String(category),
  sort_order: index,
}))

const tables: RestaurantTable[] = Array.from({ length: 6 }, (_, index) => ({
  id: 'table-' + (index + 1),
  label: 'T' + (index + 1),
  zone: index < 4 ? 'Main room' : 'Window',
  seats: index < 4 ? 4 : 2,
  is_active: true,
  sort_order: index,
}))

function ago(minutes: number) { return new Date(Date.now() - minutes * 60_000).toISOString() }

const openOrders: PosOpenOrder[] = [
  {
    id: 'pos-unpaid-02', display_code: 'MK-104', status: 'pending', total_cents: 4250,
    created_at: ago(9), customer_name: null, pax: 2, table_id: 'table-2', table_label: 'T2',
    delivery_type: 'dine_in', source: 'counter', notes: 'Serve together',
  },
  {
    id: 'pos-paid-05', display_code: 'MK-107', status: 'preparing', total_cents: 1850,
    created_at: ago(5), customer_name: null, pax: 1, table_id: 'table-5', table_label: 'T5',
    delivery_type: 'dine_in', source: 'counter',
  },
]

const posData = {
  categories,
  itemsByCategory: new Map(categories.map(category => [
    category.id, items.filter(item => item.category_id === category.id),
  ])),
  modifierGroupsByItem: new Map(),
  itemsWithModifiers: new Set<string>(),
  noModifierItems: new Set(items.map(item => item.id)),
  loadModifierGroupsForItem: unavailable,
  tables,
  openOrders,
  loading: false,
  menuReady: true,
  error: null,
  refresh: unavailable,
}
const lease = { id: 'appearance-cashier', role: 'cashier', expiresAt: Date.now() + 60 * 60 * 1000 }
export const usePosSession = () => ({ lease, networkReady: true, checking: false })
export const usePosData = () => posData
const outbox = {
  sales: [],
  problem: undefined,
  prepare: unavailable,
  confirm: unavailable,
  cancelDraft: unavailable,
  sync: unavailable,
  retryReviewed: unavailable,
  recoverPrint: unavailable,
}
export const usePosOutbox = () => outbox
export async function primePosShell() { return true }
export const automaticLocalPrintingConfigured = () => false
export const localOfflinePrinterAddress = () => ''
export const configureOfflinePrinter = unavailable
export const isPrintBridgeConfigured = () => false
export const printViaBridge = unavailable

function order(params: Pick<AdminOrder, 'id' | 'display_code' | 'status' | 'source' | 'delivery_type'> & Partial<AdminOrder>, minutes: number): AdminOrder {
  return {
    total_cents: 1450,
    delivery_fee_cents: 0,
    created_at: ago(minutes),
    delivery_address_json: null,
    customer_phone: null,
    customer_name: null,
    fulfillment_type: 'asap',
    scheduled_for: null,
    notes: null,
    include_cutlery: false,
    ...params,
  }
}

const kitchenOrders = [
  order({ id: 'k1', display_code: 'MK-108', status: 'paid', source: 'telegram', delivery_type: 'self_pickup', total_cents: 1700, notes: 'Pack the sauce separately.' }, 6),
  order({ id: 'k2', display_code: 'MK-107', status: 'preparing', source: 'counter', delivery_type: 'dine_in', table_label: 'T5', pax: 1, total_cents: 1850 }, 18),
  order({ id: 'k3', display_code: 'MK-104', status: 'pending', source: 'counter', delivery_type: 'dine_in', table_label: 'T2', pax: 2, total_cents: 4250, notes: 'Serve together.' }, 29),
]
const kitchenState = { orders: kitchenOrders, loading: false, error: null, hasLoaded: true, refresh: unavailable }
const itemsByOrderId: Record<string, KitchenItem[]> = {
  k1: [{ id: 'dish-1', name: 'Basil Chicken Rice', quantity: 1, notes: null, modifiers: ['Fried egg'] }],
  k2: [{ id: 'dish-2', name: 'Basil Beef Rice', quantity: 1, notes: 'Less chilli', modifiers: [] }],
  k3: [
    { id: 'dish-3', name: 'Basil Chicken Rice', quantity: 2, notes: null, modifiers: [] },
    { id: 'dish-4', name: 'Crispy Tofu Rice', quantity: 1, notes: null, modifiers: [] },
  ],
}
export const useKitchenOrders = () => kitchenState
export const useKitchenOrderItems = () => ({ itemsByOrderId, loading: false, error: null })
