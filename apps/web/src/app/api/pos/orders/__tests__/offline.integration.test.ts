import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest, NextResponse } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const requireRole = vi.hoisted(() => vi.fn())
vi.mock('@/lib/admin/require-role', () => ({ requireRole }))

import { POST } from '../route'

const menuId = '11111111-1111-4111-8111-111111111111'
const cashier = '99999999-9999-4999-8999-999999999999'
const secondCashier = '88888888-8888-4888-8888-888888888888'
// One past instant where the UTC and local business dates differ, still
// inside the offline import tolerance no matter when the suite runs.
const previousUtcDay = new Date(Date.now() - 2 * 86_400_000)
previousUtcDay.setUTCHours(16, 15, 0, 0)
const soldAt = previousUtcDay.toISOString()
const soldMalaysiaDay = new Date(previousUtcDay.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
let db: PGlite

const migration = (file: string) => resolve('supabase/migrations', file)
const runSQL = async (path: string) => db.exec(await readFile(path, 'utf8'))

function requestBody(overrides = {}) {
  return {
    order_type: 'take_away',
    payment_method: 'cash',
    customer_name: 'Walk-in',
    items: [{ menu_item_id: menuId, quantity: 1 }],
    idempotency_key: randomUUID(),
    recorded_by_staff_id: cashier,
    expected_total_cents: 1250,
    sold_at: soldAt,
    print_locally: true,
    ...overrides,
  }
}

function request(body: object) {
  return new NextRequest('http://localhost/api/pos/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const rpc = vi.fn(async (
  name: string,
  args: { p_actor_id: string; p_order: unknown; p_items: unknown },
) => {
  // Only execute the known product routine. This uses the real persistence code
  // behind the staff/transport mock, not a JavaScript imitation of idempotency.
  if (name !== 'create_pos_order_once') {
    throw new Error('Expected the idempotent POS RPC')
  }
  try {
    const result = await db.query<{ result: unknown }>(
      'SELECT public.create_pos_order_once($1, $2::jsonb, $3::jsonb) AS result',
      [args.p_actor_id, JSON.stringify(args.p_order), JSON.stringify(args.p_items)],
    )
    return { data: result.rows[0].result, error: null }
  } catch (error) {
    const pg = error as { message: string; code: string }
    return { data: null, error: { message: pg.message, code: pg.code } }
  }
})
const from = vi.fn(() => {
  throw new Error('Offline idempotent replay must reach the database RPC before mutable checks')
})

function authorize(id = cashier) {
  requireRole.mockResolvedValue({ user: { id }, supabase: { rpc, from } })
}

async function counts() {
  const { rows } = await db.query<{ orders: number; items: number; payments: number; print_jobs: number }>(`
    SELECT
      (SELECT count(*)::int FROM public.orders) AS orders,
      (SELECT count(*)::int FROM public.order_items) AS items,
      (SELECT count(*)::int FROM public.payments) AS payments,
      (SELECT count(*)::int FROM public.print_jobs) AS print_jobs
  `)
  return rows[0]
}

describe('offline cash synchronisation through POST /api/pos/orders', () => {
  beforeAll(async () => {
    db = new PGlite()
    await runSQL(resolve('scripts/fixtures/offline-pos-minimal.sql'))
    for (const file of [
      '20261202090000_print_jobs.sql',
      '20261202093000_print_job_retry.sql',
      '20261206100000_print_job_metrics.sql',
      '20261206220000_print_jobs_remove_legacy_marker.sql',
      '20261212160000_pos_include_cutlery.sql',
      '20261213181000_pos_idempotency.sql',
      '20261213182000_pos_payment_date_reports.sql',
    ]) {
      await runSQL(migration(file))
    }
  }, 30_000)

  beforeEach(async () => {
    await db.exec(`
      TRUNCATE public.orders CASCADE;
      UPDATE public.menu_items SET price_cents = 1250, is_available = true;
    `)
    vi.clearAllMocks()
    authorize()
  })

  afterAll(async () => { await db?.close() })

  it.each(['cash', 'qr_pay'])('keeps %s order instructions separate from dish notes on replay', async (method) => {
    const dineIn = method === 'qr_pay'
    const tableId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    if (dineIn) await db.query("INSERT INTO public.restaurant_tables (id, label) VALUES ($1, 'T1')", [tableId])
    const sale = requestBody({
      payment_method: method,
      ...(dineIn ? { order_type: 'dine_in', table_id: tableId, pax: 2, sold_at: new Date().toISOString(), print_locally: false } : {}),
      notes: '  Pack separately\nNo peanuts  ',
      items: [{ menu_item_id: menuId, quantity: 1, notes: 'Less rice' }],
    })
    const first = await POST(request(sale))
    expect(first.status).toBe(201)
    const retry = await POST(request(sale))
    expect(await retry.json()).toEqual(await first.json())
    const changed = await POST(request({ ...sale, notes: 'Changed after collection' }))
    expect(changed.status).toBe(409)
    expect(await changed.json()).toMatchObject({ code: 'pos_idempotency_conflict' })
    expect((await db.query(
      'SELECT o.notes AS instructions, i.notes AS dish FROM public.orders o JOIN public.order_items i ON i.order_id = o.id'
    )).rows).toEqual([{ instructions: 'Pack separately\nNo peanuts', dish: 'Less rice' }])
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: dineIn ? 2 : 0 })
  })

  it('enforces the order note limit before committing and treats whitespace as absent', async () => {
    const long = await POST(request(requestBody({ notes: 'a'.repeat(501) })))
    expect(long.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
    for (const notes of ['   \n ', 'a'.repeat(500)]) {
      expect((await POST(request(requestBody({ notes })))).status).toBe(201)
    }
    expect((await db.query('SELECT notes FROM public.orders ORDER BY notes NULLS FIRST')).rows)
      .toEqual([{ notes: null }, { notes: 'a'.repeat(500) }])
  })

  it('returns the original sale when the first reply was lost, even if the menu changed', async () => {
    const frozen = requestBody()
    const first = await POST(request(frozen))
    expect(first.status).toBe(201)
    // This is the timeout-after-commit case: hold the original response on
    // the server side and resend the immutable local payload on reconnect.
    await db.exec('UPDATE public.menu_items SET price_cents = 2000, is_available = false')
    const retry = await POST(request(JSON.parse(JSON.stringify(frozen))))
    expect(retry.status).toBe(201)
    const original = await first.json()
    expect(await retry.json()).toEqual(original)
    expect(original).toMatchObject({
      idempotency_key: frozen.idempotency_key,
      payment_method: 'cash',
      status: 'paid',
      total_cents: 1250,
    })
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 0 })
    const { rows: [payment] } = await db.query<{ method: string; paid_at: Date; amount_cents: number }>(
      'SELECT method, amount_cents, paid_at FROM public.payments',
    )
    expect(payment).toMatchObject({ method: 'cash', amount_cents: 1250 })
    expect(payment.paid_at.toISOString()).toBe(soldAt)
    // Later order updates must not recreate cloud jobs for a local-owned print.
    await db.query("UPDATE public.orders SET status = 'accepted' WHERE id = $1", [original.order_id])
    expect((await counts()).print_jobs).toBe(0)
    expect(from).not.toHaveBeenCalled()
  })

  it('treats parallel HTTP retries as one sale and one payment', async () => {
    // PGlite runs in one process. The companion Docker probe covers genuine
    // overlapping PostgreSQL sessions and waits for a held transaction.
    const frozen = requestBody({ print_locally: false })
    const responses = await Promise.all(Array.from({ length: 4 }, () => POST(request(frozen))))
    for (const response of responses) expect(response.status).toBe(201)
    const results = await Promise.all(responses.map((response) => response.json()))
    expect(new Set(results.map((result) => result.order_id)).size).toBe(1)
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 2 })
    const { rows } = await db.query<{ job_type: string }>('SELECT job_type FROM public.print_jobs ORDER BY job_type')
    expect(rows.map(({ job_type }) => job_type)).toEqual(['kitchen_docket', 'receipt'])
  })

  it('attributes a delayed pickup to its Malaysia paid date and keeps QR distinct from cash', async () => {
    const frozen = requestBody()
    const saved = await POST(request(frozen))
    expect(saved.status).toBe(201)
    // Legacy online flow still accepts QR; unlike offline cash it never sends
    // a backdated sold_at and neither payment has a Stripe/Billplz identifier.
    await db.query('SELECT public.create_pos_order($1, $2::jsonb, $3::jsonb)', [
      cashier,
      JSON.stringify({ order_number: 'MK-ONLINE-QR', order_type: 'take_away', payment_method: 'qr_pay' }),
      JSON.stringify(frozen.items),
    ])
    const { rows: report } = await db.query<{
      report_payment_method: string; business_date: string; report_amount_cents: string
    }>(`
      SELECT report_payment_method, report_amount_cents::text,
             ((report_paid_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date)::text AS business_date
      FROM public.sales_report_paid_orders ORDER BY report_paid_at, id
    `)
    expect(report).toHaveLength(2)
    expect(report[0]).toEqual({
      report_payment_method: 'cash', report_amount_cents: '1250', business_date: soldMalaysiaDay,
    })
    expect(report[1]).toMatchObject({ report_payment_method: 'qr_pay', report_amount_cents: '1250' })
    expect(report[1].business_date).not.toBe(soldMalaysiaDay)
    const { rows: daily } = await db.query(`
      SELECT order_count::int, revenue_cents::int, pickup_count::int
      FROM public.analytics_daily_business_summary WHERE order_date = $1::date
    `, [soldMalaysiaDay])
    expect(daily).toEqual([{ order_count: 1, revenue_cents: 1250, pickup_count: 1 }])
  })

  it('allows keyed online QR but does not treat it as offline payment', async () => {
    const rejects = [
      requestBody({ payment_method: 'qr_pay', sold_at: new Date().toISOString(), print_locally: true }),
      requestBody({ payment_method: 'qr_pay', print_locally: false }),
    ]
    for (const sale of rejects) {
      const result = await POST(request(sale))
      expect(result.status).toBe(409)
      expect(await result.json()).toMatchObject({ code: 'pos_qr_requires_online' })
    }
    expect(await counts()).toEqual({ orders: 0, items: 0, payments: 0, print_jobs: 0 })

    const online = requestBody({ payment_method: 'qr_pay', sold_at: new Date().toISOString(), print_locally: false })
    const accepted = await POST(request(online))
    const retried = await POST(request(online))
    expect(accepted.status).toBe(201)
    expect(retried.status).toBe(201)
    const result = await accepted.json()
    expect(result).toMatchObject({ idempotency_key: online.idempotency_key, payment_method: 'qr_pay' })
    expect(await retried.json()).toEqual(result)
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 2 })
  })

  it('rejects key reuse with changed cash amount or items, without new effects', async () => {
    const frozen = requestBody()
    expect((await POST(request(frozen))).status).toBe(201)
    for (const changed of [
      { ...frozen, expected_total_cents: 1249 },
      { ...frozen, items: [{ menu_item_id: menuId, quantity: 2 }] },
      { ...frozen, print_locally: false },
    ]) {
      const response = await POST(request(changed))
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'pos_idempotency_conflict' })
    }
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 0 })
  })

  it('does not reveal or duplicate a sale when a different cashier submits its UUID', async () => {
    const frozen = requestBody()
    expect((await POST(request(frozen))).status).toBe(201)
    authorize(secondCashier)
    const wrongStaff = await POST(request(frozen))
    expect(wrongStaff.status).toBe(403)
    expect(await wrongStaff.json()).toMatchObject({ code: 'pos_staff_changed' })
    const keyCollision = await POST(request({ ...frozen, recorded_by_staff_id: secondCashier }))
    expect(keyCollision.status).toBe(409)
    const collisionJson = await keyCollision.json()
    expect(collisionJson).toMatchObject({ code: 'pos_idempotency_conflict' })
    expect(collisionJson).not.toHaveProperty('order_id')
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 0 })
  })

  it('returns a reconciliation conflict and rolls back all writes on price drift', async () => {
    const frozen = requestBody()
    await db.exec('UPDATE public.menu_items SET price_cents = 1400')
    const response = await POST(request(frozen))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'pos_total_mismatch' })
    expect(await counts()).toEqual({ orders: 0, items: 0, payments: 0, print_jobs: 0 })
    // If staff confirm the original price is restored, the original key is
    // still usable: failed assertions must not consume a transaction key.
    await db.exec('UPDATE public.menu_items SET price_cents = 1250')
    expect((await POST(request(frozen))).status).toBe(201)
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 0 })
  })

  it('allows neither an unauthorized submission nor a partial offline payload', async () => {
    requireRole.mockResolvedValueOnce({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    })
    expect((await POST(request(requestBody()))).status).toBe(401)
    expect((await POST(request(requestBody({ expected_total_cents: undefined })))).status).toBe(400)
    expect((await POST(request(requestBody({ idempotency_key: 'not-a-uuid' })))).status).toBe(400)
    expect((await POST(request(requestBody({ recorded_by_staff_id: undefined })))).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
    expect(await counts()).toEqual({ orders: 0, items: 0, payments: 0, print_jobs: 0 })
  })

  it('never re-creates a sale whose original order has been removed', async () => {
    const frozen = requestBody()
    const first = await POST(request(frozen))
    expect(first.status).toBe(201)
    const { order_id: id } = await first.json()
    await db.query('DELETE FROM public.orders WHERE id = $1', [id])
    const retried = await POST(request(frozen))
    expect(retried.status).toBe(409)
    expect(await retried.json()).toMatchObject({ code: 'pos_order_removed' })
    expect(await counts()).toEqual({ orders: 0, items: 0, payments: 0, print_jobs: 0 })
  })

  it('replays a previously committed UUID even after it is older than the first-import window', async () => {
    const frozen = requestBody()
    const first = await POST(request(frozen))
    expect(first.status).toBe(201)
    const saved = await first.json()
    const [, args] = rpc.mock.calls[0]
    const agedAt = new Date(Date.now() - 32 * 86_400_000).toISOString()
    // Age the synthetic receipt as though the same successful import happened
    // 32 days ago. Keep its request hash, original sale time and result
    // consistent without changing the machine/database clock.
    const agedOrder = { ...(args.p_order as Record<string, unknown>), sold_at: agedAt }
    await db.query(`
      UPDATE public.pos_order_transactions
      SET sold_at = ($2::text)::timestamptz,
          request_hash = sha256(convert_to(jsonb_build_array($3::jsonb - 'order_number', $4::jsonb)::text, 'UTF8')),
          result = jsonb_set(result, '{sold_at}', to_jsonb($2::text))
      WHERE idempotency_key = $1::uuid
    `, [frozen.idempotency_key, agedAt, JSON.stringify(agedOrder), JSON.stringify(args.p_items)])
    await db.query('UPDATE public.payments SET paid_at = $1::timestamptz WHERE order_id = $2::uuid', [
      agedAt, saved.order_id,
    ])
    const replay = await POST(request({ ...frozen, sold_at: agedAt }))
    expect(replay.status).toBe(201)
    expect(await replay.json()).toEqual({ ...saved, sold_at: agedAt })
    expect(await counts()).toEqual({ orders: 1, items: 1, payments: 1, print_jobs: 0 })
  })

  it('holds out-of-window first submissions for review without creating a payment', async () => {
    for (const when of [new Date(Date.now() + 10 * 60_000), new Date(Date.now() - 32 * 86_400_000)]) {
      const response = await POST(request(requestBody({ sold_at: when.toISOString() })))
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'pos_invalid_sold_at' })
    }
    expect(await counts()).toEqual({ orders: 0, items: 0, payments: 0, print_jobs: 0 })
  })

  it('does not grant direct offline-sale RPC access to anon or authenticated roles', async () => {
    const { rows: [row] } = await db.query(`
      SELECT
        has_function_privilege('anon','public.create_pos_order_once(uuid,jsonb,jsonb)','execute') AS anon,
        has_function_privilege('authenticated','public.create_pos_order_once(uuid,jsonb,jsonb)','execute') AS authenticated,
        has_function_privilege('service_role','public.create_pos_order_once(uuid,jsonb,jsonb)','execute') AS service_role
    `)
    expect(row).toEqual({ anon: false, authenticated: false, service_role: true })
  })
})
