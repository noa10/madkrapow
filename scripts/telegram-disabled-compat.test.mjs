// Verify the PR's shared entry points against the real pre-Telegram schema.
// No provider traffic: signatures are local; Stripe retrieval and email are synthetic.
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { clientFor } from './fixtures/bot-pickup-db.mjs'

const f = vi.hoisted(() => ({
  staff: '22000000-0000-4000-8000-000000000043',
  signing: 'whsec_fixture_no_network',
  pending: new Map(),
  email: vi.fn(),
  notify: vi.fn(),
  delivery: vi.fn(),
  verifyLegacy: 'legacy_offline_fixture',
  workerSecret: 'Z'.repeat(40),
}))
let db
let schema
let requests
function fixtureClient() {
  const client = clientFor(db)
  return {
    from(table) {
      const q = client.from(table)
      const select = q.select
      // The fixture returns rows with all values; also verify the SQL
      // projection so a test cannot accidentally miss a migration dependency.
      q.select = (projection = '*') => {
        for (const col of projection.split(',').map(part => part.trim())) {
          if (col !== '*') expect(schema.get(table)?.has(col), table + '.' + col).toBe(true)
        }
        return select()
      }
      return q
    },
    rpc(...args) { throw new Error('Unneeded RPC while Telegram is disabled: ' + args[0]) },
  }
}

vi.mock('@supabase/ssr', () => ({ createServerClient: fixtureClient }))
vi.mock('@/lib/supabase/server', () => ({ getServiceClient: fixtureClient }))
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: async () => ({ user: { id: f.staff, app_metadata: { role: 'cashier' } }, supabase: fixtureClient() }),
}))
vi.mock('@/lib/grabfood/schedule', () => ({ scheduleAfterResponse: task => requests.push(task) }))
vi.mock('@/lib/notifications/shipping-emails', () => ({ sendOrderConfirmationEmail: f.email }))
vi.mock('@/lib/bots/order-notifications', () => ({ sendOrderStatusNotification: f.notify }))
vi.mock('@/lib/services/order-fulfillment', () => ({ fulfillDeliveryOrder: f.delivery }))
vi.mock('@/lib/validators/env', () => ({ env: {
  STRIPE_SECRET_KEY: 'sk_test_fixture', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
  STRIPE_WEBHOOK_SECRET: f.signing, STRIPE_ENABLED: true, HUBBOPOS_ENABLED: false,
  WHATSAPP_VERIFY_TOKEN: f.verifyLegacy, TELEGRAM_WEBHOOK_SECRET: 'Y'.repeat(40),
} }))
vi.mock('stripe', async original => {
  const { default: SDK } = await original()
  return { default: class StripeFixture extends SDK {
    constructor(...args) {
      super(...args)
      this.checkout.sessions.retrieve = async id => {
        if (!f.pending.has(id)) throw new Error('Unexpected test session')
        return f.pending.get(id)
      }
    }
  } }
})

import { POST as stripePost } from '@/app/api/webhooks/stripe/route'
import { POST as verify } from '@/app/api/checkout/verify/route'
import { POST as status } from '@/app/api/admin/orders/[id]/status/route'
import { POST as telegram } from '@/app/api/bots/telegram/webhook/route'
import { POST as reconcile } from '@/app/api/cron/telegram-pickup/reconcile/route'
import { GET as legacyVerify, POST as legacyMessage } from '@/app/api/bots/whatsapp/webhook/route'
import { clearSession, getOrCreateSession } from '@/lib/bots/conversation'

const origin = 'https://shop.fixture.invalid'
const q = async (sql, args=[]) => (await db.query(sql, args)).rows
const post = (path, body, headers={}) => new NextRequest(origin + path, {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers },
})

beforeAll(async () => {
  db = new PGlite({ extensions: { uuid_ossp } })
  await db.exec(await readFile('scripts/fixtures/offline-pos-restore/fixture.sql', 'utf8'))
  const cutoff = '20261214183000'
  const files = (await readdir('supabase/migrations')).filter(name => name.endsWith('.sql') && name < cutoff).sort()
  for (const file of files) {
    await db.exec(await readFile('supabase/migrations/' + file, 'utf8'))
    await db.exec('RESET ALL; RESET ROLE;')
  }
  schema = new Map()
  for (const row of await q("select table_name,column_name from information_schema.columns where table_schema='public'")) {
    if (!schema.has(row.table_name)) schema.set(row.table_name, new Set())
    schema.get(row.table_name).add(row.column_name)
  }
  await q("insert into auth.users(id,raw_app_meta_data) values($1,'{\"role\":\"cashier\"}')",[f.staff])
}, 30_000)
afterAll(async () => { await db?.close() })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('keeps ordinary Stripe webhook, verify, POS/admin and bot-disabled paths on the pre-pickup schema', async () => {
  expect(schema.has('telegram_pickup_installation')).toBe(false)
  expect(schema.get('bot_sessions').has('draft_modifiers')).toBe(false)
  const fixtures = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://db.fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-only',
    STRIPE_WEBHOOK_SECRET: f.signing, TELEGRAM_PICKUP_WORKER_SECRET: f.workerSecret,
    TELEGRAM_PICKUP_MODE: undefined, TELEGRAM_PICKUP_ENABLE_HOSTED: undefined,
  }
  for (const [key, value] of Object.entries(fixtures)) vi.stubEnv(key,value)
  const network = vi.fn(async () => { throw new Error('No provider traffic') })
  vi.stubGlobal('fetch', network)
  requests = []
  const create = async (n, source, orderStatus) => (await q(
    "insert into orders(order_number,source,status,delivery_type,payment_method,stripe_session_id,subtotal_cents,total_cents) values ($1,$2,$3,'self_pickup',$4,$5,1500,1500) returning id",
    [n, source, orderStatus, source === 'counter' ? 'cash' : 'stripe', source === 'counter' ? null : 'cs_test_' + n],
  ))[0].id
  const stripeSession = (id, number) => ({ id: 'cs_test_' + number, status: 'complete', mode: 'payment',
    payment_status: 'paid', amount_total: 1500, currency: 'myr', payment_intent: 'pi_' + number,
    metadata: { order_id: id }, livemode: false,
  })
  const signed = (session, type = 'checkout.session.completed') => {
    const wire = JSON.stringify({id:'evt_fixture',type,livemode:false,data:{object:session}})
    const stripe = new Stripe('sk_test_fixture')
    const signature = stripe.webhooks.generateTestHeaderString({payload:wire,secret:f.signing})
    return new NextRequest(origin + '/api/webhooks/stripe', {
      method: 'POST', body: wire, headers: { 'stripe-signature': signature },
    })
  }

  const web = await create('WEBPAY', 'web', 'pending')
  expect((await stripePost(signed(stripeSession(web, 'WEBPAY')))).status).toBe(200)
  expect((await stripePost(signed(stripeSession(web, 'WEBPAY')))).status).toBe(200)
  expect((await stripePost(signed(stripeSession(web, 'WEBPAY'), 'checkout.session.expired'))).status).toBe(200)
  const fallback = await create('WEBVERIFY', 'web', 'pending')
  f.pending.set('cs_test_WEBVERIFY', stripeSession(fallback, 'WEBVERIFY'))
  const verified = await verify(post('/api/checkout/verify', { orderId: fallback }))
  expect(verified.status).toBe(200)
  expect(await verified.json()).toMatchObject({success:true, status:'preparing'})
  expect(await q("select status,amount_cents from payments where order_id in ($1,$2)",[web,fallback])).toEqual(
    [{status:'succeeded',amount_cents:1500},{status:'succeeded',amount_cents:1500}],
  )
  expect(f.email).toHaveBeenCalledTimes(2)
  expect(f.delivery).not.toHaveBeenCalled()

  const counter = await create('POSPICKUP', 'counter', 'preparing')
  const mark = async (id, next) => status(post('/api/admin/orders/' + id + '/status', {status:next}), {params:Promise.resolve({id})})
  expect(await (await mark(counter,'ready')).json()).toMatchObject({success:true,status:'delivered'})
  expect(await (await mark(web,'ready')).json()).toMatchObject({success:true,status:'ready'})
  for (const task of requests) await task()
  expect(f.notify).toHaveBeenCalledTimes(2)
  expect(await q("select event_type from order_events where order_id in ($1,$2)",[counter,web])).toEqual(
    [{event_type:'status_changed'},{event_type:'status_changed'}],
  )

  const challenge = new NextRequest(origin + '/api/bots/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=' + f.verifyLegacy + '&hub.challenge=fixture')
  const legacy = await legacyVerify(challenge)
  expect(legacy.status).toBe(200)
  expect(await legacy.text()).toBe('fixture')
  expect((await legacyMessage(post('/api/bots/whatsapp/webhook', {entry:[]}))).status).toBe(200)
  const former = await getOrCreateSession('whatsapp', '60100000000')
  const cleared = await clearSession(former.id)
  expect(cleared).toMatchObject({current_state:'idle',cart_json:[]})

  const off = await telegram(post('/api/bots/telegram/webhook', {}, {'x-telegram-bot-api-secret-token':'Y'.repeat(40)}))
  expect(off.status).toBe(200)
  expect((await reconcile(post('/api/cron/telegram-pickup/reconcile', {}, {authorization:'Bearer ' + f.workerSecret}))).status).toBe(503)
  expect(network).not.toHaveBeenCalled()
}, 20_000)
