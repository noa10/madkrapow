import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Fast CI gate for the real SQL verifier, with no network/host Postgres.
// scripts/verify-pos-offline-restore.sh additionally exercises pg_dump/pg_restore.
const file = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
let db, repair, verify

describe('offline POS restore permissions', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(await file('scripts/fixtures/offline-pos-minimal.sql'))
    await db.exec(`
      ALTER ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE TABLE public.categories (id uuid PRIMARY KEY);
      ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.orders, public.payments, public.refunds,
        public.menu_items, public.order_items, public.categories TO authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    `)
    for (const migration of [
      '20261202090000_print_jobs.sql',
      '20261202093000_print_job_retry.sql',
      '20261206100000_print_job_metrics.sql',
      '20261206220000_print_jobs_remove_legacy_marker.sql',
      '20261212160000_pos_include_cutlery.sql',
      '20261213181000_pos_idempotency.sql',
      '20261213182000_pos_payment_date_reports.sql',
      '20261213183000_guard_uncertain_print_jobs.sql',
    ]) {
      await db.exec(await file(`supabase/migrations/${migration}`))
    }
    repair = await file('supabase/migrations/20261214100000_pos_restore_permissions.sql')
    verify = await file('scripts/backups/verify_pos_permissions.sql')
    await db.exec(repair)
    await db.exec(verify)
  }, 30_000)

  afterAll(async () => { await db?.close() })

  it('resets broad defaults for the intended readers, is repeatable and can be checked read-only', async () => {
    await db.exec(repair)
    await db.exec('BEGIN READ ONLY')
    try {
      await db.exec(verify)
      const { rows } = await db.query(`
        SELECT
          has_table_privilege('service_role','public.pos_order_transactions','SELECT') AS audit,
          has_table_privilege('service_role','public.pos_order_transactions','UPDATE') AS edit,
          has_table_privilege('authenticated','public.sales_report_paid_orders','SELECT') AS report,
          has_table_privilege('authenticated','public.sales_report_paid_orders','INSERT') AS insert_sale,
          has_function_privilege('service_role','public.guard_pos_local_print()','EXECUTE') AS direct_trigger
      `)
      expect(rows).toEqual([{ audit: true, edit: false, report: true, insert_sale: false, direct_trigger: false }])
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  // Change only the disposable fixture metadata, never invoke a protected
  // routine as a client. Every negative probe rolls back independently.
  it.each([
    ['missing staff reader', 'REVOKE SELECT ON public.sales_report_paid_orders FROM authenticated'],
    ['stale report writer', 'GRANT UPDATE ON public.analytics_daily_business_summary TO authenticated'],
    ['ledger default', 'GRANT ALL ON public.pos_order_transactions TO service_role'],
    ['missing backend write', 'REVOKE EXECUTE ON FUNCTION public.create_pos_order_once(uuid,jsonb,jsonb) FROM service_role'],
    ['default function grant', 'GRANT EXECUTE ON FUNCTION public.resolve_uncertain_print_job(uuid,text,timestamptz) TO PUBLIC'],
    ['grant option', 'GRANT SELECT ON public.sales_report_paid_orders TO authenticated WITH GRANT OPTION'],
    ['column grant', 'GRANT SELECT(order_number) ON public.pos_order_transactions TO authenticated'],
    ['unexpected reader', 'CREATE ROLE test_extra_reader; GRANT SELECT ON public.sales_report_paid_orders TO test_extra_reader'],
    ['missing role', 'ALTER ROLE anon RENAME TO missing_client'],
    ['wrong role attributes', 'ALTER ROLE service_role NOBYPASSRLS'],
    ['missing managed auth grant', 'REVOKE USAGE ON SCHEMA auth FROM authenticated'],
    ['missing base table grant', 'REVOKE SELECT ON public.payments FROM authenticated'],
    ['disabled row protection', 'ALTER TABLE public.pos_order_transactions DISABLE ROW LEVEL SECURITY'],
    ['wrong view mode', 'ALTER VIEW public.sales_report_paid_orders RESET (security_invoker)'],
    ['missing report function', 'ALTER FUNCTION public.analytics_top_items(date,date) RENAME TO unexpected_name'],
    ['disabled local printer guard', 'ALTER TABLE public.print_jobs DISABLE TRIGGER trg_guard_pos_local_print'],
  ])('refuses %s', async (_, change) => {
    await db.exec('BEGIN')
    try {
      await db.exec(change)
      await expect(db.exec(verify)).rejects.toThrow('Offline POS ACL:')
    } finally {
      await db.exec('ROLLBACK')
    }
  })
})
