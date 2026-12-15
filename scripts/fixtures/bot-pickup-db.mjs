// Historical restaurant tables in a disposable embedded PostgreSQL database.
// RPC names, argument contracts and trigger behavior come from the real migration.
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { expect } from 'vitest'

const migration = name => readFile(new URL('../../supabase/migrations/' + name, import.meta.url), 'utf8')

export async function openPilotDatabase() {
  const db = new PGlite()
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; ' +
    "CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$; " +
    'CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$')
  // Real historical store/menu/customer/order tables, no Supabase extensions.
  await db.exec((await migration('001_initial_schema.sql')).replace('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";', ''))
  for (const name of ['008_scheduled_bulk_orders.sql','010_add_order_item_image_url.sql','034_cutlery_preference.sql',
    '042_bot_customers.sql','043_orders_source.sql','044_bot_sessions.sql','045_store_bot_config.sql']) {
    await db.exec(await migration(name))
  }
  const channels = await migration('049_channel_model.sql')
  await db.exec(channels.slice(channels.indexOf('CREATE TABLE payments'),channels.indexOf('-- PART C: refunds')))
  await db.exec((await migration('20261126131000_menu_archival.sql')).split('-- Parent and child writes')[0])
  await db.exec('ALTER TABLE orders ADD COLUMN payment_method text; ' +
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role; ' +
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon,authenticated,service_role;')
  await db.exec(await migration('20261214183000_bot_pickup_pilot.sql'))
  return db
}

// Restrict the local PostgREST shim to the exact application RPCs.
export const calls = {
  list_telegram_pickup_reconciliation: 'p_limit,p_binding',
  record_telegram_pickup_issue: 'p_order_id,p_binding,p_code',
  clear_telegram_pickup_processor_issue: 'p_order_id,p_binding',
  claim_telegram_pickup_notifications: 'p_binding,p_limit',
  telegram_pickup_notification_payload: 'p_binding,p_id,p_token',
  finish_telegram_pickup_notification: 'p_binding,p_id,p_token,p_outcome,p_wait_seconds',
  telegram_pickup_health: 'p_binding',
  claim_bot_event: 'p_platform,p_user_id,p_event_id,p_token',
  finish_bot_event: 'p_token,p_success',
  reserve_bot_pickup: 'p_session_id,p_platform,p_user_id,p_draft_key,p_hours,p_cancel,p_token',
  attach_bot_pickup: 'p_session_id,p_order_id,p_stripe_id',
  release_bot_pickup: 'p_session_id,p_order_id,p_stripe_id',
}
export async function botRpc(db, name, args) {
  if (!Object.hasOwn(calls, name)) throw Error('Unexpected test RPC')
  const keys = calls[name].split(',')
  expect(Object.keys(args).sort()).toEqual([...keys].sort())
  const many = ['list_telegram_pickup_reconciliation','claim_telegram_pickup_notifications'].includes(name)
  const sql = (many ? 'select * from public.' : 'select public.') + name + '(' +
    keys.map((key,i) => key + ' => $' + (i+1)).join(',') + ') as result'
  try {
    const { rows } = await db.query(sql, keys.map(key => args[key]))
    return { data: many ? rows : rows[0].result, error: null }
  } catch (error) {
    if (!error.message.startsWith('bot_')) throw error
    return { data: null, error: { message: error.message } }
  }
}

// Just the PostgREST transport is replaced. Bound values visit the real SQL
// tables, triggers and service RPCs. The adapter never opens an HTTP socket.
export function clientFor(db) {
  const id = name => {
    if (!/^[a-z_]+$/.test(name)) throw Error('Unexpected fixture identifier')
    return name
  }
  return {
    rpc: (name, args) => botRpc(db, name, args),
    from(table) {
      id(table)
      let insert, update, orderBy = '', limit = ''
      const params = []
      const where = []
      const bind = val => {
        params.push(Array.isArray(val) ? JSON.stringify(val) : val)
        return '$' + params.length
      }
      async function execute(one = false) {
        let sql = 'select * from ' + table
        if (insert) sql = 'insert into ' + table + '(' + Object.keys(insert).map(id).join(',') +
          ') values(' + Object.values(insert).map(bind).join(',') + ')'
        if (update) sql = 'update ' + table + ' set ' + Object.entries(update).map(([key,val]) =>
          id(key) + '=' + bind(val)).join(',')
        if (where.length) sql += ' where ' + where.join(' and ')
        sql += update || insert ? ' returning *' : orderBy + limit
        const { rows } = await db.query(sql, params)
        return { data: one ? rows[0] ?? null : rows, error: null }
      }
      const q = {
        select: () => q,
        insert: val => { insert = val; return q },
        update: val => { update = val; return q },
        eq: (key,val) => { where.push(id(key) + '=' + bind(val)); return q },
        is: (key,val) => { expect(val).toBeNull(); where.push(id(key) + ' is null'); return q },
        in: (key,vals) => {
          where.push(vals.length ? id(key) + ' in (' + vals.map(bind).join(',') + ')' : 'false')
          return q
        },
        order: (key, opts) => { orderBy = ' order by ' + id(key) + (opts.ascending ? ' asc' : ' desc'); return q },
        limit: n => { limit = ' limit ' + bind(n); return q },
        range: (from,to) => {
          if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from<0 || to<from) throw Error('Unexpected range')
          limit = ' limit ' + bind(to-from+1) + ' offset ' + bind(from)
          return q
        },
        single: () => execute(true),
        maybeSingle: () => execute(true),
        then: (ok,fail) => execute().then(ok,fail),
      }
      return q
    },
  }
}
