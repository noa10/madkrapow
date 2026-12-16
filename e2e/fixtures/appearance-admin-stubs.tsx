import { forwardRef, lazy, Suspense, type AnchorHTMLAttributes, type ImgHTMLAttributes, type ComponentType } from 'react'
import { HubboPosHealthSummary } from '../../apps/web/src/components/admin/settings/HubboPosHealthCard'
import { fixtureOrderDetail, fixtureRows, fixtureState } from './appearance-admin-data'

const url = new URL(window.location.href)
const variant = fixtureState(url)
const role = url.searchParams.get('staff') || 'admin'
const user = { id: 'synthetic-staff', email: 'staff@example.invalid', app_metadata: { role }, user_metadata: {} }
const snapshot = { user, role }
const noop = () => {}
const unavailable = (): never => { throw new Error('Writes and external providers are disabled in the appearance fixture') }
const replaceRoute = (destination: string) => {
  const target = new URL(destination, url)
  if (target.origin !== url.origin || !target.pathname.startsWith('/admin')) unavailable()
  window.location.href = target.href
}
const router = { push: replaceRoute, replace: replaceRoute, refresh: () => location.reload(), back: () => history.back() }
const params = { id: url.pathname.split('/').at(-1) }

export const FixtureLink = forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement>>(
  (props, ref) => <a {...props} ref={ref} />,
)
FixtureLink.displayName = 'FixtureLink'

export function FixtureImage({ alt = '', fill, className, ...props }: ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- fixture-only replacement for Next's image loader
    <img alt={alt} {...props} className={fill ? 'absolute inset-0 h-full w-full ' + (className ?? '') : className} />
  )
}
export function FixtureDynamic<T extends object>(
  load: () => Promise<ComponentType<T> | { default: ComponentType<T> }>,
  options?: { loading?: ComponentType },
) {
  const Content = lazy(async () => {
    const result = await load()
    return typeof result === 'object' && 'default' in result ? result : { default: result }
  })
  const Loading = options?.loading
  return function FixtureDynamicContent(props: T) {
    return <Suspense fallback={Loading ? <Loading /> : null}><Content {...props} /></Suspense>
  }
}

export const usePathname = () => url.pathname
export const useSearchParams = () => url.searchParams
export const useRouter = () => router
export const useParams = () => params
export const redirect = () => { throw new Error('Unexpected redirect in staff appearance fixture') }
export const notFound = () => { throw new Error('Unexpected missing route in staff appearance fixture') }
export const getCachedAdminAuth = () => snapshot
export async function getAdminAuth() { return snapshot }
export const subscribeAdminAuth = () => noop

type Row = Record<string, unknown>
type QueryResult = { data: Row[] | Row | null; count: number; error: { message: string } | null }
function fixtureResult(rows: Row[], single = false): Promise<QueryResult> {
  if (variant === 'loading') return new Promise(() => {})
  if (variant === 'error') return Promise.resolve({ data: null, count: 0, error: { message: 'Fixture read unavailable' } })
  return Promise.resolve({ data: single ? rows[0] ?? null : rows, count: rows.length, error: null })
}
function createQuery(rows: Row[]) {
  const query = {
    select: () => query, order: () => query, limit: () => query, range: () => query,
    gte: () => query, gt: () => query, lte: () => query, lt: () => query,
    neq: () => query, or: () => query, ilike: () => query, is: () => query, not: () => query,
    eq: (key: string, value: unknown) => createQuery(rows.filter(row => !(key in row) || row[key] === value)),
    in: (key: string, values: unknown[]) => createQuery(rows.filter(row => !(key in row) || values.includes(row[key]))),
    abortSignal: () => query,
    single: () => fixtureResult(rows, true),
    maybeSingle: () => fixtureResult(rows, true),
    insert: unavailable, update: unavailable, delete: unavailable, upsert: unavailable,
    then: (resolve: (result: QueryResult) => unknown, reject: (reason: unknown) => unknown) =>
      fixtureResult(rows).then(resolve, reject),
  }
  return query
}
function channel() {
  const subscription = { on: () => subscription, subscribe: () => subscription, unsubscribe: noop }
  return subscription
}
const client = {
  from: (name: string) => createQuery(fixtureRows(name, variant)),
  rpc: async (name: string) => {
    if (name !== 'get_order_detail') return unavailable()
    if (variant === 'loading') return new Promise(() => {})
    return {
      data: variant === 'populated' ? fixtureOrderDetail() : null,
      error: variant === 'error' ? { message: 'Fixture read unavailable' } : null,
    }
  },
  channel, removeChannel: noop,
  auth: {
    getUser: async () => ({ data: { user }, error: null }),
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: noop } } }),
  },
  storage: { from: () => ({ upload: unavailable, remove: unavailable, getPublicUrl: unavailable }) },
}
export const getBrowserClient = () => client
export async function getServerClient() { return client }
export const env = {}
export const isPrintBridgeConfigured = () => false
export const printViaBridge = unavailable
export const printJobInBrowser = unavailable
export const printReceiptInBrowser = unavailable
export function HubboPosHealthCard() {
  return <HubboPosHealthSummary health={{
    enabled: true, settingsEnabled: true, envEnabled: false, healthStatus: 'degraded', circuitState: 'half_open',
    pendingQueue: 2, lastSyncAt: null, lastError: 'Synthetic delayed retry', lastErrorAt: null, unavailableReason: null,
  }} />
}
