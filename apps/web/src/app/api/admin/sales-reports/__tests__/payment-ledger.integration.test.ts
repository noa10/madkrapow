import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { malaysiaReportDateTime, salesReportRange } from '@/lib/reports/sales-report'

let db: PGlite

const definition = `
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
  CREATE TABLE public.orders (
    id text PRIMARY KEY, order_number text NOT NULL, status text NOT NULL, source text,
    delivery_type text, subtotal_cents int NOT NULL, delivery_fee_cents int NOT NULL DEFAULT 0,
    discount_cents int NOT NULL DEFAULT 0, total_cents int NOT NULL,
    stripe_payment_intent_id text, billplz_bill_id text, payment_method text,
    created_at timestamptz NOT NULL, owner_id text
  );
  CREATE TABLE public.payments (
    id text PRIMARY KEY, order_id text REFERENCES public.orders, amount_cents int NOT NULL,
    currency text NOT NULL DEFAULT 'MYR', method text, status text, paid_at timestamptz,
    created_at timestamptz NOT NULL
  );
  CREATE TABLE public.refunds (
    id text PRIMARY KEY, payment_id text REFERENCES public.payments,
    order_id text REFERENCES public.orders, amount_cents int NOT NULL, refunded_at timestamptz
  );
  CREATE TABLE public.menu_items (id text PRIMARY KEY, name text);
  CREATE TABLE public.order_items (
    id text PRIMARY KEY, order_id text REFERENCES public.orders, menu_item_id text,
    menu_item_name text, quantity int, line_total_cents int
  );
  ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
  GRANT SELECT ON public.orders, public.payments, public.refunds TO authenticated;
  CREATE POLICY own_order ON public.orders FOR SELECT TO authenticated
    USING (owner_id = current_setting('test.owner_id', true));
`

const fixtures = `
  INSERT INTO public.orders
    (id, order_number, status, source, delivery_type, subtotal_cents, total_cents, created_at,
     payment_method, stripe_payment_intent_id, billplz_bill_id, owner_id)
  VALUES
    ('cash', 'CASH', 'picked_up', 'counter', 'self_pickup', 1500, 1500, '2026-12-14T01:00:00Z', 'qr_pay', NULL, NULL, 'owner-a'),
    ('qr', 'QR', 'paid', 'counter', 'dine_in', 2300, 2300, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-b'),
    ('legacy', 'LEGACY', 'paid', 'counter', 'self_pickup', 500, 500, '2026-12-13T11:00:00Z', NULL, NULL, NULL, 'owner-a'),
    ('legacy-qr', 'LEGACY-QR', 'picked_up', 'counter', 'self_pickup', 650, 650, '2026-12-13T10:00:00Z', 'qr_pay', NULL, NULL, 'owner-a'),
    ('legacy-gateway', 'LEGACY-STRIPE', 'delivered', 'web', 'delivery', 1000, 1000, '2026-12-13T09:00:00Z', NULL, 'historical', NULL, 'owner-a'),
    ('failed', 'FAILED', 'paid', 'counter', 'self_pickup', 2300, 2300, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('pending', 'PENDING', 'pending', 'counter', 'dine_in', 2300, 2300, '2026-12-13T12:00:00Z', NULL, NULL, NULL, 'owner-a'),
    ('cancelled', 'CANCELLED', 'cancelled', 'counter', 'self_pickup', 2300, 2300, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('refunded', 'REFUNDED', 'paid', 'counter', 'self_pickup', 2300, 2300, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('reversed', 'REVERSED', 'paid', 'counter', 'self_pickup', 2300, 2300, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('qr-old', 'QR-OLD', 'paid', 'counter', 'dine_in', 900, 900, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('unsettled', 'UNSETTLED', 'ready', 'counter', 'dine_in', 1500, 1500, '2026-12-13T12:00:00Z', 'cash', NULL, NULL, 'owner-a'),
    ('mixed', 'MIXED', 'paid', 'counter', 'self_pickup', 1400, 1400, '2026-12-12T03:00:00Z', 'cash', NULL, NULL, 'owner-a');
  INSERT INTO public.payments
    (id, order_id, amount_cents, method, status, paid_at, created_at)
  VALUES
    ('p1', 'cash', 1250, 'cash', 'succeeded', '2026-12-13T15:59:59.999999Z', '2026-12-14T01:00:00Z'),
    ('p2', 'qr', 2300, 'qr_pay', 'succeeded', '2026-12-13T16:00:00Z', '2026-12-14T01:00:00Z'),
    ('p3', 'failed', 2300, 'qr_pay', 'failed', NULL, '2026-12-13T12:00:00Z'),
    ('p4', 'cancelled', 2300, 'cash', 'succeeded', '2026-12-13T12:00:00Z', '2026-12-13T12:00:00Z'),
    ('p5', 'refunded', 2300, 'cash', 'refunded', '2026-12-13T12:00:00Z', '2026-12-13T12:00:00Z'),
    ('p6', 'qr-old', 900, 'qr_pay', 'succeeded', NULL, '2026-12-13T13:00:00Z'),
    ('p7', 'reversed', 2300, 'cash', 'succeeded', '2026-12-13T10:00:00Z', '2026-12-13T10:00:00Z'),
    ('p8', 'mixed', 800, 'cash', 'succeeded', '2026-12-12T04:00:00Z', '2026-12-12T04:00:00Z'),
    ('p9', 'mixed', 600, 'qr_pay', 'succeeded', '2026-12-12T04:03:00Z', '2026-12-12T04:03:00Z');
  INSERT INTO public.refunds VALUES ('r1', 'p7', 'reversed', 2300, '2026-12-13T14:00:00Z');
  INSERT INTO public.order_items VALUES ('item-cash', 'cash', 'menu-cash', 'Test pickup item', 2, 1250);
`

async function day(date: string) {
  const { startISO, endISOExclusive } = salesReportRange('custom', new Date(), date, date)
  const result = await db.query<{
    id: string
    report_payment_method: string
    report_amount_cents: number
    report_date_estimated: boolean
  }>(`
    SELECT id, report_payment_method, report_amount_cents, report_date_estimated
    FROM public.sales_report_paid_orders
    WHERE report_paid_at >= $1 AND report_paid_at < $2 ORDER BY id
  `, [startISO, endISOExclusive])
  return result.rows
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(definition)
  // Test replacement of the existing business summary, including its types.
  for (const path of [
    '20261127150000_analytics_range_items.sql',
    '20261213182000_pos_payment_date_reports.sql',
  ]) {
    await db.exec(await readFile(`supabase/migrations/${path}`, 'utf8'))
  }
  await db.exec(fixtures)
}, 30_000)

afterAll(async () => db?.close())

describe('POS payment date sales reports', () => {
  it('uses tender amount/method and the exclusive Malaysia midnight across late upload', async () => {
    expect(await day('2026-12-13')).toEqual([
      { id: 'cash', report_payment_method: 'cash', report_amount_cents: 1250, report_date_estimated: false },
      { id: 'legacy', report_payment_method: 'unknown', report_amount_cents: 500, report_date_estimated: true },
      { id: 'legacy-gateway', report_payment_method: 'stripe', report_amount_cents: 1000, report_date_estimated: true },
      { id: 'legacy-qr', report_payment_method: 'qr_pay', report_amount_cents: 650, report_date_estimated: true },
      { id: 'qr-old', report_payment_method: 'qr_pay', report_amount_cents: 900, report_date_estimated: true },
    ])
    expect(await day('2026-12-14')).toEqual([
      { id: 'qr', report_payment_method: 'qr_pay', report_amount_cents: 2300, report_date_estimated: false },
    ])
  })

  it('aggregates split tenders once without mislabeling them as cash', async () => {
    expect(await day('2026-12-12')).toEqual([
      { id: 'mixed', report_payment_method: 'mixed', report_amount_cents: 1400, report_date_estimated: false },
    ])
  })

  it('makes remote summaries and top-item reports agree on the offline sale date', async () => {
    expect((await db.query(`
      SELECT order_count, revenue_cents, pickup_count
      FROM public.analytics_daily_business_summary WHERE order_date = '2026-12-13'
    `)).rows).toEqual([{ order_count: 5, revenue_cents: 4300, pickup_count: 3 }])
    expect((await db.query(`
      SELECT public.analytics_top_items('2026-12-13', '2026-12-13')->>'items_sold' AS items_sold
    `)).rows).toEqual([{ items_sold: '2' }])
  })

  it('does not grant anonymous read or bypass existing order isolation', async () => {
    expect((await db.query(`
      SELECT has_table_privilege('anon', 'public.sales_report_paid_orders', 'SELECT') AS can_read
    `)).rows).toEqual([{ can_read: false }])
    await db.exec("SET ROLE authenticated; SET test.owner_id = 'owner-b'")
    try {
      expect((await db.query('SELECT id FROM public.sales_report_paid_orders')).rows).toEqual([{ id: 'qr' }])
    } finally {
      await db.exec('RESET ROLE')
    }
  })

  it('formats documents on the store clock, not the browser timezone', () => {
    expect(malaysiaReportDateTime('2026-12-13T15:59:59.000Z')).toBe('2026-12-13 23:59')
    expect(malaysiaReportDateTime('2026-12-13T16:00:00.000Z')).toBe('2026-12-14 00:00')
    expect(salesReportRange('thisWeek', new Date('2026-12-13T16:00:00.000Z'))).toEqual({
      startISO: '2026-12-13T16:00:00.000Z',
      endISOExclusive: '2026-12-20T16:00:00.000Z',
    })
  })
})
