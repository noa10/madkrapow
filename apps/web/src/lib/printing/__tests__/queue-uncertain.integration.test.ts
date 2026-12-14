import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const JOB = '7eed73c8-aba8-42b2-8b2a-bf51ddea72a2'
const ORDER = '7581d81e-ce3c-443f-bec9-372b9b5adfb7'
let db: PGlite
const claim = () => db.query<{ id: string; claim_token: string }>("SELECT id, claim_token FROM claim_print_jobs('bridge', 1)")
const state = async () => (await db.query<{ status: string; last_error: string | null; updated: string }>(
  'SELECT status, last_error, updated_at::text AS updated FROM print_jobs WHERE id=$1', [JOB]
)).rows[0]

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE orders(id uuid PRIMARY KEY, status text);
    CREATE TABLE print_jobs (id uuid PRIMARY KEY, order_id uuid, job_type text, status text DEFAULT 'pending',
      attempts int DEFAULT 0, available_at timestamptz DEFAULT now(), locked_until timestamptz, printed_at timestamptz,
      last_error text, claimed_by text, claim_token uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE print_job_events (job_id uuid, order_id uuid, job_type text, event text, channel text, detail text);
    INSERT INTO orders VALUES ('${ORDER}', 'paid');
    INSERT INTO print_jobs (id, order_id, job_type) VALUES ('${JOB}', '${ORDER}', 'receipt');
  `)
  const migration = readFileSync(resolve('supabase/migrations/20261213183000_guard_uncertain_print_jobs.sql'), 'utf8')
  await db.exec(migration)
}, 30_000)
afterEach(async () => { await db?.close() })

describe('uncertain durable server print jobs', () => {
  it('never automatically reclaims an expired lease; a stale ack cannot change the review state', async () => {
    const old = (await claim()).rows[0]
    await db.exec("UPDATE print_jobs SET locked_until = now() - interval '1 second'")
    expect((await claim()).rows).toEqual([])
    expect(await state()).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/^PRINT_OUTCOME_UNCERTAIN:/) })
    await db.query('SELECT ack_print_job($1, true, NULL, $2)', [JOB, old.claim_token])
    await db.query('SELECT retry_print_job($1)', [JOB])
    expect((await claim()).rows).toEqual([])
    const observed = await state()
    await db.query("SELECT resolve_uncertain_print_job($1, 'reprint', $2)", [JOB, observed.updated])
    const current = (await claim()).rows[0]
    expect(current.claim_token).not.toBe(old.claim_token)
    await db.query('SELECT ack_print_job($1, true, NULL, $2)', [JOB, old.claim_token])
    expect(await state()).toMatchObject({ status: 'printing' })
  })

  it('parks uncertain sends until staff confirm the physical receipt, and rejects stale confirmation', async () => {
    const current = (await claim()).rows[0]
    await db.query('SELECT ack_print_job($1, false, $2, $3)', [
      JOB, 'PRINT_OUTCOME_UNCERTAIN: connection broke during write', current.claim_token
    ])
    const observed = await state()
    await db.query("SELECT resolve_uncertain_print_job($1, 'verified_printed', '2000-01-01T00:00Z')", [JOB])
    expect(await state()).toEqual(observed)
    await db.query("SELECT resolve_uncertain_print_job($1, 'verified_printed', $2)", [JOB, observed.updated])
    expect(await state()).toMatchObject({ status: 'printed', last_error: null })
    expect((await claim()).rows).toEqual([])
  })

  it('keeps explicit pre-write failures retryable', async () => {
    const current = (await claim()).rows[0]
    await db.query('SELECT ack_print_job($1, false, $2, $3)', [JOB, 'TCP connection refused', current.claim_token])
    expect(await state()).toMatchObject({ status: 'pending', last_error: 'TCP connection refused' })
    await db.exec("UPDATE print_jobs SET available_at = now() - interval '1 second'")
    expect((await claim()).rows).toHaveLength(1)
  })
})
