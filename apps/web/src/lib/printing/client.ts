/**
 * Browser-side print delivery: the /pos and admin pages talk to the LAN print
 * bridge over http://localhost (Chrome exempts localhost from mixed-content
 * blocking). Unconfigured bridge = silent no-op so pages stay usable without
 * printing hardware.
 */

export type PrintJobType = 'kitchen_docket' | 'receipt' | 'grabfood_ticket'

export function isPrintBridgeConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_PRINT_BRIDGE_URL)
}

export interface BridgePrintResult {
  ok: boolean
  error?: string
}

const JOB_LABELS: Record<PrintJobType, string> = {
  receipt: 'receipt',
  kitchen_docket: 'kitchen docket',
  grabfood_ticket: 'GrabFood ticket',
}

/** How long the print dialog waits for the receipt logo before opening anyway. */
export const PRINT_ASSET_TIMEOUT_MS = 2000

/**
 * Resolve once every image in the popup has loaded or failed, or after
 * `timeoutMs` so a slow asset never blocks the print dialog.
 */
function waitForImages(doc: Document, timeoutMs: number): Promise<void> {
  const images = doc.images ? Array.from(doc.images) : []
  const pending = images.filter((image) => !image.complete)
  if (pending.length === 0) return Promise.resolve()
  return new Promise((resolve) => {
    let remaining = pending.length
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(finish, timeoutMs)
    for (const image of pending) {
      const done = () => {
        remaining -= 1
        if (remaining === 0) finish()
      }
      image.addEventListener('load', done, { once: true })
      image.addEventListener('error', done, { once: true })
    }
  })
}

/**
 * Render a print job as HTML in a popup and hand it to the browser's print
 * dialog. The popup must be opened synchronously inside the click handler
 * (before the first `await`) or pop-up blockers will drop it.
 */
export async function printJobInBrowser(
  orderId: string,
  type: PrintJobType
): Promise<BridgePrintResult> {
  const label = JOB_LABELS[type]
  const popup = window.open('', '_blank')
  if (!popup) return { ok: false, error: `Allow pop-ups to print a ${label}.` }
  popup.opener = null
  popup.document.title = `Loading ${label}`
  popup.document.body.textContent = `Loading ${label}…`

  try {
    const res = await fetch('/api/print/jobs/receipt-document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: orderId, type }),
    })
    if (!res.ok) throw new Error(`Unable to load ${label} (HTTP ${res.status})`)
    const data = await res.json() as { html: string }
    if (popup.closed) {
      return { ok: false, error: `${label.charAt(0).toUpperCase()}${label.slice(1)} window was closed.` }
    }
    popup.document.open()
    popup.document.write(data.html)
    popup.document.close()

    const button = popup.document.createElement('button')
    button.textContent = `Print ${label}`
    // The button is live while the logo is still loading. If staff already
    // opened the print dialog themselves, don't open a second one afterwards.
    let printedManually = false
    button.onclick = () => {
      printedManually = true
      popup.print()
    }
    popup.document.body.prepend(button)
    const style = popup.document.createElement('style')
    style.textContent = '@media print { button { display: none; } }'
    popup.document.head.append(style)
    popup.focus()
    // document.write starts the logo load asynchronously; printing before it
    // finishes produces a logo-less receipt.
    await waitForImages(popup.document, PRINT_ASSET_TIMEOUT_MS)
    if (printedManually) return { ok: true }
    if (popup.closed) {
      return { ok: false, error: `${label.charAt(0).toUpperCase()}${label.slice(1)} window was closed.` }
    }
    popup.print()
    return { ok: true }
  } catch (err) {
    popup.close()
    return { ok: false, error: err instanceof Error ? err.message : `Unable to load ${label}` }
  }
}

export async function printReceiptInBrowser(orderId: string): Promise<BridgePrintResult> {
  return printJobInBrowser(orderId, 'receipt')
}

export async function printViaBridge(
  orderId: string,
  type: PrintJobType
): Promise<BridgePrintResult> {
  const base = process.env.NEXT_PUBLIC_PRINT_BRIDGE_URL
  if (!base) return { ok: false, error: 'Print bridge not configured' }

  const token = process.env.NEXT_PUBLIC_PRINT_BRIDGE_TOKEN
  try {
    const res = await fetch(`${base}/print`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ order_id: orderId, type }),
    })
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      return { ok: false, error: data.error ?? `Bridge returned HTTP ${res.status}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Bridge unreachable' }
  }
}
