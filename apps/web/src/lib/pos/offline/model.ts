/** Paid cash sales are replayed unchanged after the cashier confirms receipt. */
export interface PosCashDraft {
  idempotency_key: string
  expected_total_cents: number
  items: { menu_item_id: string; quantity: number; modifier_ids: string[]; notes?: string }[]
  order_type: 'dine_in' | 'take_away'
  payment_method: 'cash' | 'qr_pay'
  table_id?: string
  pax?: number
  customer_name?: string
  /** Whole-order instructions, distinct from individual dishes' notes. */
  notes?: string
  include_cutlery: boolean
}

export interface PosCashRequest extends PosCashDraft {
  sold_at: string
  print_locally: boolean
  recorded_by_staff_id: string
}

export interface PosLocalTicketLine {
  name: string
  quantity: number
  unit_price_cents: number
  modifiers: string[]
  item_note?: string
}

export type PosPrintType = 'receipt' | 'kitchen_docket'
export type PosPrintState = 'ready' | 'sending' | 'sent' | 'uncertain' | 'failed'

export interface PosPrintJob {
  type: PosPrintType
  state: PosPrintState
  recoveryId?: string
  browser?: boolean
}

export interface PosLocalSale {
  id: string
  staffId: string
  startedAt: string
  draft: PosCashDraft
  request?: PosCashRequest
  status: 'awaiting_cash' | 'pending' | 'review' | 'synced'
  lines: PosLocalTicketLine[]
  tableLabel?: string
  jobs: PosPrintJob[]
  orderCode?: string
  problem?: string
}

export function confirmCash(sale: PosLocalSale, soldAt: string): PosLocalSale {
  if (sale.status !== 'awaiting_cash') return sale
  // The browser owns both local tickets for durable cash sales, including
  // those taken online. QR requires a connection and retains cloud printing.
  const isCash = sale.draft.payment_method === 'cash'
  return {
    ...sale,
    status: 'pending',
    request: {
      ...sale.draft,
      sold_at: soldAt,
      print_locally: isCash,
      recorded_by_staff_id: sale.staffId,
    },
    jobs: isCash ? [
      { type: 'receipt', state: 'ready' },
      { type: 'kitchen_docket', state: 'ready' },
    ] : [],
  }
}

export type SyncResponse =
  | { kind: 'synced'; orderCode: string }
  | { kind: 'reauth' | 'retry' }
  | { kind: 'review'; message: string }

/** Never clear a payment on a partial or unrelated success response. */
export function classifySyncResponse(
  status: number, json: unknown, expected: PosCashDraft,
): SyncResponse {
  if (status === 401 || status === 403) return { kind: 'reauth' }
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: 'retry' }
  const body = json && typeof json === 'object' ? json as Record<string, unknown> : {}
  if ((status === 200 || status === 201)
    && body.idempotency_key === expected.idempotency_key
    && body.status === 'paid'
    && body.payment_method === expected.payment_method
    && body.total_cents === expected.expected_total_cents
    && typeof body.order_id === 'string' && body.order_id) {
    const code = body.display_code ?? body.order_number
    if (typeof code === 'string' && code) return { kind: 'synced', orderCode: code }
  }
  if (status >= 400 && status < 500) {
    return { kind: 'review', message: typeof body.error === 'string' ? body.error : `Order needs review (HTTP ${status}).` }
  }
  return { kind: 'retry' }
}

export function adaptSyncResult(sale: PosLocalSale, result: SyncResponse): PosLocalSale {
  if (sale.status !== 'pending') return sale
  if (result.kind === 'synced') return { ...sale, status: 'synced', orderCode: result.orderCode }
  if (result.kind === 'review') return { ...sale, status: 'review', problem: result.message }
  return sale
}
