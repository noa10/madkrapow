import type { PosLocalSale, PosPrintType } from './model'

export const LOCAL_PRINTER_KEY = 'mk-pos-offline-printer-v1'
export const DEFAULT_LOCAL_BRIDGE = 'http://127.0.0.1:7420'

interface LocalPrinterConfig { url: string; token: string }

function localBridgeUrl(raw: string): string {
  const parsed = new URL(raw.trim())
  const [a, b] = parsed.hostname.split('.').map(Number)
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(parsed.hostname)
  const privateIpv4 = ipv4 && (
    a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  )
  if (!['http:', 'https:'].includes(parsed.protocol) ||
      !(parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || privateIpv4) ||
      parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('Use the local bridge address, e.g. http://127.0.0.1:7420.')
  }
  return parsed.origin
}

export function configureOfflinePrinter(config: LocalPrinterConfig | null): void {
  if (!config) {
    localStorage.removeItem(LOCAL_PRINTER_KEY)
    return
  }
  const token = config.token.trim()
  if (token.length < 16) throw new Error('Use the separate offline print token (at least 16 characters).')
  localStorage.setItem(LOCAL_PRINTER_KEY, JSON.stringify({ url: localBridgeUrl(config.url), token }))
}

export function localOfflinePrinterAddress(): string {
  return offlinePrinterConfig()?.url ?? DEFAULT_LOCAL_BRIDGE
}

function offlinePrinterConfig(): LocalPrinterConfig | null {
  try {
    const raw = localStorage.getItem(LOCAL_PRINTER_KEY)
    const config = raw ? JSON.parse(raw) : null
    if (!config || typeof config.token !== 'string' || config.token.length < 16) return null
    return { url: localBridgeUrl(config.url), token: config.token }
  } catch {
    return null
  }
}

function headers(token: string) {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
}

export function automaticLocalPrintingConfigured() {
  return offlinePrinterConfig() !== null
}

export type BridgeStatus = 'sent' | 'failed' | 'sending' | 'uncertain' | 'absent'

async function parseBridge(response: Response, statusLookup: boolean): Promise<BridgeStatus> {
  if (statusLookup && response.status === 404) return 'absent'
  const result = await response.json().catch(() => null)
  if (result?.status === 'sent' || result?.status === 'failed' ||
      result?.status === 'sending' || result?.status === 'uncertain') return result.status
  return 'uncertain'
}

export async function queryOfflinePrint(
  sale: PosLocalSale, type: PosPrintType, recoveryId?: string
): Promise<BridgeStatus> {
  const config = offlinePrinterConfig()
  if (!config) return 'uncertain'
  try {
    const query = new URLSearchParams({ transaction_id: sale.id, type })
    if (recoveryId) query.set('recovery_id', recoveryId)
    return await parseBridge(await fetch(`${config.url}/offline-print/status?${query}`, {
      headers: headers(config.token),
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(3000),
    }), true)
  } catch {
    return 'uncertain'
  }
}

export async function submitOfflinePrint(
  sale: PosLocalSale, type: PosPrintType, recoveryId?: string
): Promise<BridgeStatus> {
  const config = offlinePrinterConfig()
  if (!sale.request || !config) return 'failed'
  try {
    return await parseBridge(await fetch(`${config.url}/offline-print`, {
      method: 'POST',
      headers: headers(config.token),
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(3500),
      body: JSON.stringify({
        transaction_id: sale.id,
        type,
        occurred_at: sale.request.sold_at,
        items: sale.lines,
        total_cents: sale.request.expected_total_cents,
        order_type: sale.request.order_type === 'dine_in' ? 'dine_in' : 'takeaway',
        customer_name: sale.request.customer_name,
        order_note: sale.request.notes,
        table_label: sale.tableLabel,
        include_cutlery: sale.request.include_cutlery,
        ...(recoveryId ? { reprint: true, recovery_id: recoveryId } : {}),
      }),
    }), false)
  } catch {
    return 'uncertain'
  }
}

/**
 * Ticket text comes from the already-persisted snapshot, not cloud HTML. Use
 * textContent so product names and customer notes cannot become active HTML.
 */
export function fillBrowserPrint(popup: Window, sale: PosLocalSale, type: PosPrintType, reprint: boolean) {
  const title = type === 'receipt' ? 'Cash receipt' : 'Kitchen docket'
  popup.document.title = title
  const content = popup.document.createElement('pre')
  content.style.whiteSpace = 'pre-wrap'
  content.style.overflowWrap = 'anywhere'
  const money = (value: number) => `RM ${(value / 100).toFixed(2)}`
  content.textContent = [
    'MAD KRAPOW',
    `${reprint ? 'REPRINT · ' : ''}${title}`,
    `Local sale: ${sale.id.slice(0, 8)}`,
    sale.request?.sold_at ? new Date(sale.request.sold_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' }) : '',
    sale.draft.order_type === 'take_away' ? `Pickup · ${sale.draft.customer_name ?? 'Walk-in'}` : `Dine-in${sale.tableLabel ? ` · Table ${sale.tableLabel}` : ''}`,
    ...(type === 'kitchen_docket' && sale.draft.include_cutlery ? ['Include cutlery'] : []),
    ...sale.lines.flatMap((line) => [
      `${line.quantity} × ${line.name}${type === 'receipt' ? `  ${money(line.quantity * line.unit_price_cents)}` : ''}`,
      ...line.modifiers.map((modifier) => `  + ${modifier}`),
      ...(line.item_note ? [`  Note: ${line.item_note}`] : []),
    ]),
    ...(sale.request?.notes ? ['Special instructions:', sale.request.notes] : []),
    ...(type === 'receipt' ? [`Total: ${money(sale.draft.expected_total_cents)}`, 'Payment: Cash'] : []),
  ].filter(Boolean).join('\n')
  popup.document.body.replaceChildren(content)
  popup.focus()
  popup.print()
}
