import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import Stripe from 'stripe'
import { NextRequest } from 'next/server'
import { clientFor } from './fixtures/bot-pickup-db.mjs'
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ids = vi.hoisted(() => ({
  tg: 900101,
  category: 'f1000000-0000-4000-8000-000000000002',
  item: 'f1000000-0000-4000-8000-000000000003',
  group: 'f1000000-0000-4000-8000-000000000004',
  mild: 'f1000000-0000-4000-8000-000000000005',
  egg: 'f1000000-0000-4000-8000-000000000006',
  optional: 'f1000000-0000-4000-8000-000000000007',
  extra: 'f1000000-0000-4000-8000-000000000008',
  token: '900101:' + 'X'.repeat(32),
  tgSecret: 'T'.repeat(48),
  worker: 'W'.repeat(48),
  signing: 'whsec_synthetic',
  account: 'acct_StagingOnly',
  url: 'https://checkout.stripe.com/c/pay/cs_test_synthetic_pickup',
}))
const state = vi.hoisted(() => ({ messages: [], latest: [], stripe: [], failNextLink: false, kitchen: vi.fn(), notify: vi.fn(), dispatch: vi.fn(), email: vi.fn() }))

vi.mock('@/lib/validators/env', () => ({ env: {
  NEXT_PUBLIC_URL: 'https://preview.invalid',
  TELEGRAM_BOT_TOKEN: ids.token,
  TELEGRAM_WEBHOOK_SECRET: ids.tgSecret,
  TELEGRAM_ALLOWED_USER_IDS: String(ids.tg),
  STRIPE_SECRET_KEY: 'sk_test_offline_only',
  STRIPE_ENABLED: true, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:'pk_test_only', STRIPE_WEBHOOK_SECRET:ids.signing,
} }))
vi.mock('stripe', async importOriginal => {
  const { default: RealStripe } = await importOriginal()
  return { default: class extends RealStripe {
    constructor(...args) {
      super(...args)
      this.accounts.retrieveCurrent = async () => ({ id: ids.account })
      this.checkout.sessions = {
        create: async (body, options) => {
          const valid = state.stripe.find(row => row.key === options.idempotencyKey)
          if (valid) return valid.result
          const amount_total = body.line_items.reduce((sum, row) => sum + row.quantity * row.price_data.unit_amount, 0)
          const result = { id: 'cs_test_synthetic_pickup', mode: 'payment', url: ids.url, status: 'open', payment_status: 'unpaid', livemode: false, currency: 'myr', amount_total, metadata: body.metadata }
          state.stripe.push({ body, key: options.idempotencyKey, result })
          return result
        },
        expire: async id => {
          const found = state.stripe.find(row => row.result.id === id)
          if (!found || found.result.status !== 'open') throw Error('Only an open synthetic Stripe session can expire')
          found.result.status = 'expired'
          return found.result
        },
        retrieve: async id => {
          const found = state.stripe.find(row => row.result.id === id)
          if (!found) throw Error('Synthetic Stripe session missing')
          return found.result
        },
      }
    }
  } }
})
vi.mock('@/lib/supabase/server', () => ({ getServiceClient: () => clientFor(db) }))
vi.mock('@/lib/bots/notifications', () => ({ notifyKitchenOfPaidOrder: state.kitchen }))
vi.mock('@/lib/bots/order-notifications', () => ({ sendOrderStatusNotification: state.notify }))
vi.mock('@/lib/services/order-fulfillment', () => ({ fulfillDeliveryOrder: state.dispatch }))
vi.mock('@/lib/notifications/shipping-emails', () => ({ sendOrderConfirmationEmail: state.email }))
vi.mock('@supabase/ssr', () => ({ createServerClient: () => clientFor(db) }))

import { POST as stripeWebhook } from '@/app/api/webhooks/stripe/route'
import { POST as telegram } from '@/app/api/bots/telegram/webhook/route'
import { POST as notifyWorker } from '@/app/api/cron/telegram-pickup/notify/route'
import { telegramPickupBinding } from '@/lib/bots/telegram-deployment'

let db
const all = async (sql, values = []) => (await db.query(sql, values)).rows
const session = async () => (await all('select * from bot_sessions'))[0]
const orders = () => all('select * from orders')
beforeAll(async () => {
  db = new PGlite({ extensions: { uuid_ossp } })
  await db.exec(await readFile('scripts/fixtures/offline-pos-restore/fixture.sql', 'utf8'))
  for (const migration of (await readdir('supabase/migrations')).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/' + migration, 'utf8'))
    await db.exec('RESET ALL; RESET ROLE;')
  }
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ role: 'service_role' })])
  await db.exec(`
    update categories set is_active=false;
    insert into categories(id,name) values ('${ids.category}', 'Rice plates');
    insert into menu_items(id,category_id,name,price_cents) values ('${ids.item}','${ids.category}','QA rice plate',1200);
    insert into modifier_groups(id,name,min_selections,max_selections,sort_order) values
      ('${ids.group}','Choose two extras',2,2,1),('${ids.optional}','Extra sauce',0,1,2);
    insert into modifiers(id,name,modifier_group_id,price_delta_cents,sort_order) values
      ('${ids.mild}','Mild','${ids.group}',0,1),('${ids.egg}','Fried egg','${ids.group}',200,2),
      ('${ids.extra}','Sweet sauce','${ids.optional}',100,3);
    insert into menu_item_modifier_groups(menu_item_id,modifier_group_id,is_required) values
      ('${ids.item}','${ids.group}',true),('${ids.item}','${ids.optional}',false);
  `)
},45_000)
afterAll(async () => { await db?.close() })

async function completePayment() {
  const data = Object.assign(state.stripe[0].result, {
    payment_intent: 'pi_synthetic', payment_status: 'paid', status: 'complete',
  })
  const payload = JSON.stringify({ type: 'checkout.session.completed', id: 'evt_test_1', livemode: false, data: { object: data } })
  const signature = new Stripe('sk_test_offline_only').webhooks.generateTestHeaderString({ payload, secret: ids.signing })
  const res = await stripeWebhook(new NextRequest('https://preview.invalid/api/webhooks/stripe', {
    method: 'POST', headers: { 'stripe-signature': signature }, body: payload,
  }))
  expect(res.status, await res.text()).toBe(200)
}

function wireButtons(packet) {
  return packet.reply_markup?.inline_keyboard?.flat()
    .map(x => ({ label: x.text, id: x.callback_data, url: x.url })) ?? []
}
function button(label) {
  const available = state.latest.flatMap(wireButtons)
  const found = available.find(x => x.id && label.test(x.label))
  expect(found, 'Expected button ' + label + '; got ' + available.map(x => x.label).join(', ')).toBeTruthy()
  return found
}
function tgMessage(body) {
  return { message_id: 101, chat: { id: ids.tg, type: 'private' }, from: { id: ids.tg, first_name: 'QA', last_name: 'customer' }, ...body }
}
function client() {
  let sequence = 0
  async function dispatch(input, duplicate = false, status = 200) {
    if (!duplicate) sequence++
    const tgBody = typeof input === 'string' ?
      { message: tgMessage({ text: input }) } :
      { callback_query: { id: 'qa-' + sequence, from: { id: ids.tg, first_name: 'QA' }, message: tgMessage({ text: 'Use the buttons' }), data: input.id } }
    const body = JSON.stringify({ update_id: 2100 + sequence, ...tgBody })
    const headers = { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': ids.tgSecret }
    state.latest = []
    const req = new NextRequest('https://preview.invalid/api/bots/telegram/webhook', { method: 'POST', body, headers })
    const reply = await telegram(req)
    expect(reply.status, await reply.text()).toBe(status)
  }
  return {
    dispatch,
    choose: label => dispatch(button(label)),
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubEnv('STRIPE_WEBHOOK_SECRET',ids.signing)
  vi.stubEnv('VERCEL_ENV','preview')
  vi.stubEnv('GRABFOOD_ENABLED','false')
  vi.stubEnv('HUBBOPOS_ENABLED','false')
  state.messages = []
  state.latest = []
  state.stripe = []
  state.failNextLink = false
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'local-fake-service-role')
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_offline_only')
  vi.stubEnv('NEXT_PUBLIC_URL', 'https://preview.invalid')
  vi.stubEnv('TELEGRAM_BOT_TOKEN', ids.token)
  vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', ids.tgSecret)
  vi.stubEnv('TELEGRAM_ALLOWED_USER_IDS', String(ids.tg))
  vi.stubEnv('TELEGRAM_PICKUP_MODE', 'staging')
  vi.stubEnv('TELEGRAM_PICKUP_ACCESS', 'invite')
  vi.stubEnv('TELEGRAM_PICKUP_PAUSED', 'false')
  vi.stubEnv('TELEGRAM_PICKUP_INSTRUCTIONS', 'Collect at the synthetic test counter.')
  vi.stubEnv('TELEGRAM_PICKUP_BOT_ID', String(ids.tg))
  vi.stubEnv('TELEGRAM_PICKUP_BOT_USERNAME', 'synthetic_staging_bot')
  vi.stubEnv('TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID', ids.account)
  vi.stubEnv('TELEGRAM_PICKUP_APP_ORIGIN', 'https://preview.invalid')
  vi.stubEnv('TELEGRAM_PICKUP_DB_ORIGIN', 'https://supabase.invalid')
  vi.stubEnv('TELEGRAM_PICKUP_WORKER_SECRET', ids.worker)
  vi.stubEnv('TELEGRAM_PICKUP_ENABLE_HOSTED', 'true')
  vi.stubEnv('TELEGRAM_PICKUP_VERCEL_GIT_REF', 'fixture')
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'fixture')
  vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_only')
  vi.stubEnv('STRIPE_ENABLED', 'true')
  await db.exec('reset role; truncate orders, customers, bot_sessions, bot_event_receipts, telegram_pickup_installation cascade')
  const binding = telegramPickupBinding()
  expect(binding).toMatch(/^[0-9a-f]{64}$/)
  await all("insert into telegram_pickup_installation(mode,binding) values ('staging',$1)", [binding])
  await db.exec('set role service_role')
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => [day, { open: '00:00', close: '23:59' }]))
  // Match the hosted fixture and keep the database on its actual clock.
  if (new Date().toISOString().substring(11, 16) === '15:59') vi.setSystemTime(new Date(Date.now() - 60_000))
  await all('update store_settings set pickup_enabled=true, telegram_bot_enabled=true, telegram_kitchen_group_chat_id=null, operating_hours=$1', [hours])
  vi.stubGlobal('fetch', async (url, request) => {
    const u = new URL(url)
    if (u.origin !== 'https://api.telegram.org' || !u.pathname.startsWith('/bot' + ids.token + '/')) {
      throw Error('Unexpected outbound URL in offline QA: ' + u.hostname)
    }
    const payload = JSON.parse(request.body)
    if (state.failNextLink && JSON.stringify(payload).includes(ids.url)) {
      state.failNextLink = false
      return Response.json({ ok: false, error_code: 503 }, { status: 503 })
    }
    if (!u.pathname.endsWith('/answerCallbackQuery')) {
      state.latest.push(payload)
      state.messages.push(payload)
      expect(String(payload.chat_id)).toBe(String(ids.tg))
      for (const item of wireButtons(payload)) if (item.id) expect(Buffer.byteLength(item.id)).toBeLessThanOrEqual(64)
    }
    return Response.json({ ok: true, result: { message_id: state.messages.length } })
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Telegram private pickup journey', () => {
  it.each(['standard', 'lost payment-link response', 'explicit cancel', 'link expiry'])('customizes a pickup order: %s', async scenario => {
    const chat = client()
    await chat.dispatch('/start')
    if (state.latest.flatMap(wireButtons).some(x => /browse (pickup )?menu/i.test(x.label))) await chat.choose(/browse (pickup )?menu/i)
    await chat.choose(/rice plates/i)
    await chat.choose(/qa rice plate/i)
    await chat.choose(/^mild/i)
    await chat.choose(/^fried egg/i)
    if (state.latest.flatMap(wireButtons).some(x => /^(?:done$|add to cart)/i.test(x.label))) {
      await chat.choose(/^(?:done$|add to cart)/i)
    }
    await chat.choose(/skip/i)
    expect((await session()).cart_json).toHaveLength(1)
    await chat.choose(/view cart/i)
    await chat.choose(/checkout/i)
    expect((await session()).current_state).toBe('entering_contact')
    await chat.dispatch('QA customer not-a-phone')
    expect((await session()).current_state).toBe('entering_contact')
    await chat.dispatch('QA customer +60100000000')
    const confirm = button(/confirm.+pay|pay now/i)
    if (scenario === 'lost payment-link response') {
      state.failNextLink = true
      const before = state.messages.length
      await chat.dispatch(confirm, false, 503)
      expect(state.messages).toHaveLength(before)
      await chat.dispatch(confirm, true)
      expect(state.messages).toHaveLength(before + 1)
    } else {
      await chat.dispatch(confirm)
    }
    expect(await orders()).toHaveLength(1)
    expect(JSON.stringify(state.latest)).toContain(ids.url)
    const sends = state.messages.length
    await chat.dispatch(confirm, true)
    expect(state.messages).toHaveLength(sends)
    await chat.dispatch('/pay')
    expect(JSON.stringify(state.latest)).toContain(ids.url)
    expect(await orders()).toHaveLength(1)
    expect(state.stripe).toHaveLength(1)
    expect(state.stripe[0].result.amount_total).toBe(1400)
    const [order] = await orders()
    expect(order.display_code).toMatch(/^MK-\d+$/)
    expect(state.latest.at(-1).text).toContain(order.display_code)
    expect(order).toMatchObject({ source:'telegram', delivery_type:'self_pickup', customer_name:'QA customer',
      customer_phone:'+60100000000', delivery_fee_cents:0,delivery_address_json:null,total_cents:1400 })
    expect(await all('select modifier_name from order_item_modifiers order by modifier_name')).toEqual([
      { modifier_name:'Fried egg' },{ modifier_name:'Mild' },
    ])
    expect(state.stripe[0].body.metadata).toMatchObject({ order_id: order.id, platform: 'telegram', bot_pickup: 'telegram_v1' })
    expect(state.stripe[0].key).toBe('bot-pickup:' + order.id)
    expect(state.stripe[0].body.shipping_address_collection).toBeUndefined()
    expect((await session()).address_json ?? null).toBeNull()
    if (scenario === 'standard' || scenario === 'lost payment-link response') {
      const priorSends = state.messages.length
      await completePayment()
      await completePayment()
      expect(state.messages).toHaveLength(priorSends)
      expect(await all('select method,amount_cents,status from payments')).toEqual([
        { method:'stripe', amount_cents:1400,status:'succeeded' },
      ])
      expect((await orders())[0]).toMatchObject({ status:'preparing',dispatch_status:'not_ready' })
      expect((await session())).toMatchObject({ current_state:'idle',pending_order_id:null,cart_json:[] })
      const notify = () => notifyWorker(new NextRequest('https://preview.invalid/api/cron/telegram-pickup/notify', {
        method: 'POST', headers: { authorization: 'Bearer ' + ids.worker },
      }))
      expect(await (await notify()).json()).toMatchObject({ sent: 1 })
      expect(state.messages).toHaveLength(priorSends + 1)
      expect(state.messages.at(-1).text).toContain(order.display_code)
      expect(await (await notify()).json()).toMatchObject({ claimed: 0 })
      expect(state.messages).toHaveLength(priorSends + 1)
      expect(state.dispatch).not.toHaveBeenCalled()
      expect(state.email).not.toHaveBeenCalled()
      await chat.dispatch('/status')
      expect(JSON.stringify(state.latest)).toContain(order.display_code)
      expect(JSON.stringify(state.latest)).toMatch(/preparing/i)
      expect(state.kitchen).not.toHaveBeenCalled()
      expect(state.notify).not.toHaveBeenCalled()
    }
    if (scenario === 'explicit cancel') {
      await chat.dispatch('/cancel')
      expect((await orders())[0].status).toBe('pending')
      await chat.choose(/yes, cancel|cancel payment/i)
      expect(JSON.stringify(state.latest)).toMatch(/cancelled/i)
    }
    if (scenario === 'link expiry') {
      state.stripe[0].result.status = 'expired'
      await chat.dispatch('/pay')
      expect(JSON.stringify(state.latest)).toMatch(/expired/i)
    }
    if (['explicit cancel', 'link expiry'].includes(scenario)) {
      expect((await orders())[0].status).toBe('cancelled')
      expect((await session()).pending_order_id).toBeNull()
      expect((await session()).cart_json).toHaveLength(1)
      expect(state.stripe).toHaveLength(1)
      expect(await all('select id from payments')).toEqual([])
    }
  })
})
