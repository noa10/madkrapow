import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

// Runs the pgTAP probes from supabase/tests/print_jobs.test.sql against an
// in-memory PostgreSQL database, mirroring the Supabase integration job.
const sqlFile = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

const schema = `
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;

  CREATE TABLE public.orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_number text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'pending',
    source text NOT NULL DEFAULT 'web',
    delivery_type text NOT NULL DEFAULT 'delivery',
    subtotal_cents integer NOT NULL DEFAULT 0,
    total_cents integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE public.order_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    event_type text NOT NULL,
    old_value jsonb,
    new_value jsonb,
    actor_id uuid,
    created_at timestamptz NOT NULL DEFAULT now()
  );
`

// PGlite does not package pgTAP; these assertion functions execute the same
// checks and throw on failure, while the Supabase job runs the real pgTAP file.
const assertions = `
  CREATE FUNCTION public.plan(integer) RETURNS text LANGUAGE sql AS $$ SELECT '1..' || $1::text $$;
  CREATE FUNCTION public.is(anyelement, anyelement, text) RETURNS text LANGUAGE plpgsql AS $$
  BEGIN
    IF $1 IS DISTINCT FROM $2 THEN
      RAISE EXCEPTION 'assertion failed: % (got %, expected %)', $3, $1, $2;
    END IF;
    RETURN 'ok - ' || $3;
  END;
  $$;
  CREATE FUNCTION public.ok(boolean, text) RETURNS text LANGUAGE plpgsql AS $$
  BEGIN
    IF $1 IS NOT TRUE THEN RAISE EXCEPTION 'assertion failed: %', $2; END IF;
    RETURN 'ok - ' || $2;
  END;
  $$;
  CREATE FUNCTION public.isnt(anyelement, anyelement, text) RETURNS text LANGUAGE plpgsql AS $$
  BEGIN
    IF $1 IS NOT DISTINCT FROM $2 THEN
      RAISE EXCEPTION 'assertion failed: % (got %, expected anything else)', $3, $1;
    END IF;
    RETURN 'ok - ' || $3;
  END;
  $$;
  CREATE FUNCTION public.finish() RETURNS SETOF text LANGUAGE sql AS $$ SELECT 'finished'::text $$;
`

describe('print jobs SQL probes', () => {
  it('runs the queue lifecycle in embedded PostgreSQL', async () => {
    const db = new PGlite()
    try {
      await db.exec(schema)
      await db.exec(assertions)
      await db.exec(await sqlFile('supabase/migrations/20261202090000_print_jobs.sql'))
      await db.exec(await sqlFile('supabase/migrations/20261202093000_print_job_retry.sql'))
      await db.exec(await sqlFile('supabase/migrations/20261206100000_print_job_metrics.sql'))
      await db.exec(
        await sqlFile('supabase/migrations/20261206220000_print_jobs_remove_legacy_marker.sql')
      )
      await db.exec(await sqlFile('supabase/migrations/20261213183000_guard_uncertain_print_jobs.sql'))
      const results = await db.exec(await sqlFile('supabase/tests/print_jobs.test.sql'))
      const passed = results.flatMap((result) => result.rows).filter((row) =>
        Object.values(row).some((value) => typeof value === 'string' && value.startsWith('ok - '))
      )
      expect(passed).toHaveLength(50)
      const metrics = await db.exec(await sqlFile('supabase/tests/print_job_metrics.test.sql'))
      const passedMetrics = metrics.flatMap((result) => result.rows).filter((row) =>
        Object.values(row).some((value) => typeof value === 'string' && value.startsWith('ok - '))
      )
      expect(passedMetrics).toHaveLength(19)
    } finally {
      await db.close()
    }
  }, 30_000)
})
