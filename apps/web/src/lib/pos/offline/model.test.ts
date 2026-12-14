import { describe, expect, it } from 'vitest'
import { adaptSyncResult, classifySyncResponse, confirmCash, type PosLocalSale } from './model'

const draft: PosLocalSale = {
  id: 'tx', staffId: 'staff', startedAt: '2026-12-14T01:00:00.000Z',
  status: 'awaiting_cash', jobs: [], lines: [],
  draft: {
    idempotency_key: 'tx', expected_total_cents: 1000, order_type: 'take_away',
    items: [{ menu_item_id: 'meal', quantity: 1, modifier_ids: [] }],
    include_cutlery: false, payment_method: 'cash',
  },
}

describe('offline POS: cash state and replay', () => {
  it('freezes cash and two locally owned tickets when the cashier confirms', () => {
    const sale = confirmCash(draft, '2026-12-14T01:02:00.000Z')
    expect(sale.status).toBe('pending')
    expect(sale.request).toMatchObject({
      idempotency_key: 'tx', expected_total_cents: 1000, recorded_by_staff_id: 'staff',
      sold_at: '2026-12-14T01:02:00.000Z', print_locally: true,
    })
    expect(sale.jobs).toEqual([{ type: 'receipt', state: 'ready' }, { type: 'kitchen_docket', state: 'ready' }])
    expect(confirmCash(sale, '2026-12-14T01:03:00.000Z')).toBe(sale)
    expect(draft.request).toBeUndefined()
  })

  it('keeps network/retry failures and expired sessions recoverable', () => {
    expect(classifySyncResponse(503, null, draft.draft)).toEqual({ kind: 'retry' })
    expect(classifySyncResponse(429, null, draft.draft)).toEqual({ kind: 'retry' })
    expect(classifySyncResponse(401, null, draft.draft)).toEqual({ kind: 'reauth' })
    expect(classifySyncResponse(403, null, draft.draft)).toEqual({ kind: 'reauth' })
  })

  it('keeps the tender pending if a success reply is incomplete or mismatches the cash collected', () => {
    const receipt = {
      idempotency_key: 'tx', display_code: '14', order_id: 'original',
      status: 'paid', payment_method: 'cash', total_cents: 1000,
    }
    for (const mismatch of [{ order_id: '' }, { status: 'pending' }, { total_cents: 1050 }, { payment_method: 'qr_pay' }]) {
      expect(classifySyncResponse(201, { ...receipt, ...mismatch }, draft.draft)).toEqual({ kind: 'retry' })
    }
  })

  it('accepts only a matching response and does not overwrite a synced sale', () => {
    const pending = confirmCash(draft, draft.startedAt)
    expect(classifySyncResponse(201, { idempotency_key: 'wrong', display_code: '12' }, draft.draft))
      .toEqual({ kind: 'retry' })
    const receipt = {
      idempotency_key: 'tx', display_code: '14', order_id: 'original',
      status: 'paid', payment_method: 'cash', total_cents: 1000,
    }
    const result = classifySyncResponse(201, receipt, draft.draft)
    const synced = adaptSyncResult(pending, result)
    expect(synced).toMatchObject({ status: 'synced', orderCode: '14' })
    const conflict = classifySyncResponse(409, { error: 'Price changed' }, draft.draft)
    expect(adaptSyncResult(synced, conflict)).toBe(synced)
    expect(adaptSyncResult(pending, conflict)).toMatchObject({ status: 'review', problem: 'Price changed' })
  })
})
