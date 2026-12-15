// Actual bot service, event leases, bot SQL and lifecycle triggers. No network,
// Docker, .env, restaurant data, or Stripe account required.
import { randomUUID } from 'node:crypto'
import { botRpc, calls, openPilotDatabase } from './fixtures/bot-pickup-db.mjs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  rpc: vi.fn(), create: vi.fn(), retrieve: vi.fn(), expire: vi.fn(), settings: null, ready: true,
}))
vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ rpc: fake.rpc }) }))
vi.mock('stripe', () => ({ default: class {
  accounts = { retrieveCurrent: async () => ({ id: 'acct_synthetic' }) }
  checkout = { sessions: { create: fake.create, retrieve: fake.retrieve, expire: fake.expire } }
} }))
vi.mock('@/lib/bots/settings', async original => ({
  ...(await original()), getFreshBotSettings: async () => fake.settings,
}))
vi.mock('@/lib/bots/telegram-deployment', () => ({
  telegramDeployment: () => ({
    mode: 'staging', origin: 'https://preview.invalid', livemode: false,
    account: 'acct_synthetic', binding: 'test-binding',
  }),
  telegramPickupBinding: () => 'test-binding',
  telegramRuntimeReady: async () => fake.ready,
  telegramCanStart: settings => settings?.telegram_bot_enabled && settings?.pickup_enabled,
  telegramService: () => ({ rpc: fake.rpc }),
}))
vi.mock('@/lib/validators/env', () => ({ env: {
  STRIPE_ENABLED: true, STRIPE_SECRET_KEY: 'sk_test_synthetic', STRIPE_WEBHOOK_SECRET: 'whsec_local',
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_synthetic',
} }))

import { processBotEvent, eventStamp } from '@/lib/bots/events'
import { checkoutPickup, cancelPickup } from '@/lib/bots/checkout'
import { evaluateStripeConfig } from '@/lib/stripe/config'

const dish = randomUUID(), optional = randomUUID(), required = randomUUID(), extra = randomUUID()
const item = { menuItemId: dish, name: 'Rice', priceCents: 1200, quantity: 1,
  modifiers: [{ modifierId: required, name: 'Mild', priceDeltaCents: 0 },
    { modifierId: optional, name: 'Egg', priceDeltaCents: 200 }] }
const buyer = '900102'
const code = 'confirmation-123'
let db, session, stripe
const all = async (sql, args = []) => (await db.query(sql, args)).rows
const row = async (sql, args) => (await all(sql, args))[0]
const fresh = () => row('select * from bot_sessions where id=$1', [session.id])

const rpc = (name, args) => botRpc(db, name, args)

async function processMessage(handle, id = randomUUID()) {
  let result
  await processBotEvent('telegram', buyer, id, async recover => {
    result = await handle(recover)
  })
  return result
}
const pay = (s = session) => processMessage(() => checkoutPickup(s))

beforeAll(async () => {
  db = await openPilotDatabase()
  const category = (await row("insert into categories (name) values ('Rice') returning id")).id
  await all("insert into menu_items(id,name,price_cents,category_id) values ($1,'Rice',1200,$2)", [dish,category])
  const group = (await row("insert into modifier_groups(name,min_selections,max_selections) values('Choices',1,2) returning id")).id
  await all('insert into menu_item_modifier_groups(menu_item_id,modifier_group_id,is_required) values ($1,$2,true)',[dish,group])
  await all("insert into modifiers(id,name,price_delta_cents,modifier_group_id) values ($1,'Mild',0,$4),($2,'Egg',200,$4),($3,'Hot',0,$4)",[required,optional,extra,group])
}, 30_000)

beforeEach(async () => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
  const values = {
    NEXT_PUBLIC_URL: 'https://preview.invalid',
    NEXT_PUBLIC_SUPABASE_URL: 'https://sandbox.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service',
    STRIPE_SECRET_KEY: 'sk_test_synthetic', VERCEL_ENV: 'preview',
    HUBBOPOS_ENABLED: 'false', GRABFOOD_ENABLED: 'false',
  }
  for (const [key,value] of Object.entries(values)) vi.stubEnv(key, value)
  await db.exec('truncate bot_event_receipts,bot_sessions,orders,customers cascade; ' +
    'update store_settings set telegram_bot_enabled=true,pickup_enabled=true,operating_hours=null; ' +
    'update menu_items set price_cents=1200,is_available=true; update modifiers set is_available=true;')
  fake.settings = await row('select * from store_settings')
  fake.ready = true
  session = await row("insert into bot_sessions(platform,platform_user_id,current_state,draft_key,contact_json,cart_json) " +
    "values('telegram',$1,'confirming_order',$2,$3,$4) returning *",
    [buyer,code,{ name:'QA customer',phone:'+60100000000' },JSON.stringify([item])])
  fake.rpc.mockImplementation(rpc)
  stripe = new Map()
  fake.create.mockImplementation(async (body, { idempotencyKey }) => {
    if (!stripe.has(idempotencyKey)) stripe.set(idempotencyKey, {
      id: 'cs_test_' + randomUUID(), livemode:false, mode:'payment', url:'https://checkout.invalid/' + randomUUID(),
      amount_total:body.line_items[0].price_data.unit_amount, metadata:body.metadata, currency:'myr',
      status:'open', payment_status:'unpaid',
    })
    return stripe.get(idempotencyKey)
  })
  fake.retrieve.mockImplementation(async id => [...stripe.values()].find(s => s.id === id))
  fake.expire.mockImplementation(async id => {
    const payment = await fake.retrieve(id)
    payment.status = 'expired'
    return payment
  })
})
afterAll(async () => { vi.unstubAllEnvs(); await db?.close() })

describe('pickup transaction and event lifecycle', () => {
  it('creates one pickup with authoritative prices, no address or fee, then clears only at payment', async () => {
    const result = await pay()
    expect(fake.create.mock.calls[0][0].metadata).toMatchObject({
      bot_pickup:'telegram_v1', pilot_binding:'test-binding', platform:'telegram',
    })
    const pending = await fresh()
    expect(pending).toMatchObject({ current_state:'awaiting_payment', pending_order_id:result.orderId, cart_json:[item] })
    expect(await row('select * from orders')).toMatchObject({
      id:result.orderId, status:'pending', source:'telegram', delivery_type:'self_pickup',
      total_cents:1400, subtotal_cents:1400, payment_method:'stripe', delivery_fee_cents:0,
      delivery_address_json:null, dispatch_status:'not_ready', stripe_session_id:[...stripe.values()][0].id,
    })
    expect(await all('select modifier_name from order_item_modifiers order by modifier_name')).toEqual([{modifier_name:'Egg'},{modifier_name:'Mild'}])
    expect(await row('select * from order_items')).toMatchObject({ quantity:1, line_total_cents:1400 })
    await db.exec("update menu_items set is_available=false; update bot_sessions set last_interaction_at=now()-interval '35 minutes'")
    expect(await pay(pending)).toEqual(result)
    expect(fake.create).toHaveBeenCalledTimes(1)
    await db.exec("update orders set status='preparing',stripe_payment_intent_id='pi_synthetic'")
    expect(await all('select order_id,method,amount_cents,status from payments')).toEqual([
      { order_id:result.orderId, method:'stripe', amount_cents:1400, status:'succeeded' },
    ])
    expect(await fresh()).toMatchObject({ current_state:'idle', cart_json:[], pending_order_id:null, contact_json:null })
    await expect(pay(pending)).rejects.toThrow('no longer current')
    expect(await all('select id from orders')).toHaveLength(1)
  })

  it('replays one reservation after a lost Stripe response and recovers a new attempt only after explicit cancellation', async () => {
    const create = fake.create.getMockImplementation()
    fake.create.mockImplementationOnce(async (...args) => { await create(...args); throw Error('dropped reply') })
    await expect(pay()).rejects.toThrow('temporarily unavailable')
    expect(await all('select id from orders')).toHaveLength(1)
    const order = await pay(await fresh())
    expect(fake.create.mock.calls[0]).toEqual(fake.create.mock.calls[1])
    expect(stripe.size).toBe(1)
    const pending = await fresh()
    const restored = await processMessage(() => cancelPickup(pending))
    expect(restored).toMatchObject({ current_state:'viewing_cart', pending_order_id:null, cart_json:[item] })
    expect(fake.expire).toHaveBeenCalledTimes(1)
    await db.exec("update bot_sessions set current_state='confirming_order',draft_key='second',contact_json='{\"name\":\"QA\",\"phone\":\"+60100000000\"}'")
    const next = await pay(await fresh())
    expect(next.orderId).not.toBe(order.orderId)
    expect(stripe.size).toBe(2)
    expect(await all('select * from orders where status=$1',['pending'])).toHaveLength(1)
  })

  it('resumes a saved link when attachment acknowledgement is lost', async () => {
    let drop = true
    fake.rpc.mockImplementation(async (name, args) => {
      const response = await rpc(name,args)
      if (drop && name === 'attach_bot_pickup') { drop = false; throw Error('response lost') }
      return response
    })
    await expect(pay()).rejects.toThrow('temporarily unavailable')
    const result = await pay(await fresh())
    expect(result.checkoutUrl).toBe([...stripe.values()][0].url)
    expect(fake.create).toHaveBeenCalledTimes(1)
  })

  it('blocks cancellation of a completed payment while awaiting its signed confirmation', async () => {
    await pay()
    const pending = await fresh()
    Object.assign([...stripe.values()][0],{ status:'complete',payment_status:'paid' })
    await expect(processMessage(() => cancelPickup(pending))).rejects.toThrow('Do not pay again')
    expect(fake.expire).not.toHaveBeenCalled()
    expect((await row('select status from orders')).status).toBe('pending')
    await db.exec("update orders set status='preparing',stripe_payment_intent_id='pi_synthetic'")
    expect((await fresh()).current_state).toBe('idle')
  })

  it('accepts the matching expiry webhook winning a concurrent chat cancellation', async () => {
    await pay()
    const pending = await fresh()
    const expire = fake.expire.getMockImplementation()
    fake.expire.mockImplementationOnce(async id => {
      const saved = await expire(id)
      await db.exec("update orders set status='cancelled'")
      return saved
    })
    const result = await processMessage(() => cancelPickup(pending))
    expect(result).toMatchObject({ current_state:'viewing_cart', cart_json:[item], pending_order_id:null })
  })

  it('rolls back the payment transition if the ledger cannot be saved', async () => {
    await pay()
    await db.exec("alter table payments add constraint fixture_unavailable check(false) not valid")
    try {
      await expect(db.exec("update orders set status='preparing',stripe_payment_intent_id='pi_synthetic'")).rejects.toThrow('fixture_unavailable')
      expect((await row('select * from orders')).status).toBe('pending')
      expect((await fresh()).current_state).toBe('awaiting_payment')
    } finally {
      await db.exec('alter table payments drop constraint fixture_unavailable')
    }
  })

  it('restores an expired unpaid cart', async () => {
    await pay()
    const pending = await fresh()
    ;[...stripe.values()][0].status='expired'
    await expect(pay(pending)).rejects.toThrow('expired')
    expect(await fresh()).toMatchObject({ current_state:'viewing_cart', pending_order_id:null, cart_json:[item] })
    expect((await row('select status from orders')).status).toBe('cancelled')
  })

  it.each([
    ['price drift', "update menu_items set price_cents=1500"],
    ['sold out option', "update modifiers set is_available=false"],
    ['missing required option', "update bot_sessions set cart_json=jsonb_set(cart_json,'{0,modifiers}','[]')"],
    ['duplicate option', "update bot_sessions set cart_json=jsonb_set(cart_json,'{0,modifiers,1}',cart_json#>'{0,modifiers,0}')"],
    ['changed group limit', "update modifier_groups set max_selections=1"],
    ['removed group', "update modifier_groups set archived_at=now()"],
  ])('rolls back customer, lines and order on %s', async (_, sql) => {
    try {
      await db.exec(sql)
      await expect(pay()).rejects.toThrow('price, item or option changed')
      for (const table of ['orders','order_items','order_item_modifiers','customers']) {
        expect(await all('select * from ' + table)).toHaveLength(0)
      }
      expect(fake.create).not.toHaveBeenCalled()
    } finally {
      await db.exec('update modifier_groups set max_selections=2,archived_at=null')
    }
  })

  it('blocks checkout outside the open pickup window, without reserving anything', async () => {
    fake.settings.operating_hours = {}
    await expect(pay()).rejects.toThrow('closed')
    fake.settings.operating_hours = null
    await db.exec('update store_settings set pickup_enabled=false')
    await expect(pay()).rejects.toThrow('not available')
    expect(await all('select * from orders')).toHaveLength(0)
    expect(fake.create).not.toHaveBeenCalled()
  })

  it('recovers an issued payment link after closing without opening new checkout', async () => {
    const result = await pay()
    fake.settings.operating_hours = {}
    await db.exec("update store_settings set operating_hours='{}'")
    expect(await pay(await fresh())).toEqual(result)
    expect(fake.create).toHaveBeenCalledTimes(1)
  })

  it('releases an unlinked reservation past the minimum Stripe creation window', async () => {
    fake.create.mockRejectedValueOnce(Error('provider unavailable'))
    await expect(pay()).rejects.toThrow('temporarily unavailable')
    await db.exec("update orders set created_at=now()-interval '35 minutes'")
    await expect(pay(await fresh())).rejects.toThrow('expired')
    expect((await fresh()).current_state).toBe('viewing_cart')
    expect(fake.create).toHaveBeenCalledTimes(1)
  })

  it('allows recovery after a lost worker lease, and ignores that worker’s late acknowledgement', async () => {
    const event = { p_platform:'telegram',p_user_id:buyer,p_event_id:'interrupted' }
    const token = randomUUID()
    expect((await rpc('claim_bot_event',{...event, p_token:token})).data).toBe('start')
    await all("update bot_sessions set current_state='viewing_cart',last_event_token=$1",[token])
    await db.exec("update bot_event_receipts set lease_until=now()-interval '5 seconds'")
    expect(await processMessage(recovery=>recovery,'interrupted')).toBe(true)
    expect((await rpc('finish_bot_event',{p_token:token,p_success:false})).data).toBe(false)
  })

  it('allows only one active event and recognises completed delivery replays', async () => {
    let calls = 0
    await processMessage(async recover => {
      calls++
      expect(recover).toBe(false)
      await expect(processMessage(() => {},'second')).rejects.toThrow('temporarily unavailable')
    },'first')
    await processMessage(() => { calls++ },'first')
    expect(calls).toBe(1)
    await processMessage(() => { calls++ },'second')
    expect(calls).toBe(2)
  })

  it('distinguishes a read/touch retry from a committed cart change and a failed outbound send', async () => {
    const attempt = async (field, id) => {
      await expect(processMessage(async () => {
        await all('update bot_sessions set ' + field + ',last_event_token=$1', [eventStamp().last_event_token])
        throw Error('send interrupted')
      },id)).rejects.toThrow('send interrupted')
      return processMessage(recover => recover,id)
    }
    expect(await attempt('last_interaction_at=now()','touch')).toBe(false)
    expect(await attempt("current_state='viewing_cart'",'mutate')).toBe(true)
  })

  it.each(['whatsapp', 'unsupported', null])('rejects %s in the Telegram event and reservation RPCs', async (platform) => {
    const token = randomUUID()
    expect((await rpc('claim_bot_event', {
      p_platform: platform, p_user_id: buyer, p_event_id: 'wrong-channel', p_token: token,
    })).error).toEqual({ message: 'bot_event_invalid' })
    expect((await rpc('reserve_bot_pickup', {
      p_session_id: session.id, p_platform: platform, p_user_id: buyer, p_draft_key: code,
      p_hours: null, p_cancel: false, p_token: token,
    })).error).toEqual({ message: 'bot_session_changed' })
    expect(await all('select * from orders')).toHaveLength(0)
    expect(await all('select * from bot_event_receipts')).toHaveLength(0)
  })

  it('retains service-only grants even under broad Supabase default grants', async () => {
    const grants = await all("select proname, has_function_privilege('anon', oid,'execute') anon, " +
      "has_function_privilege('authenticated', oid,'execute') client, has_function_privilege('service_role', oid,'execute') backend " +
      "from pg_proc where proname=any($1::text[])",[Object.keys(calls)])
    expect(grants).toHaveLength(5)
    for (const grant of grants) expect(grant).toMatchObject({ anon:false,client:false,backend:true })
    expect((await row("select has_table_privilege('authenticated','bot_event_receipts','select') readable")).readable).toBe(false)
  })

  it('refuses checkout before contacting Stripe if the staging installation is not ready', async () => {
    fake.ready = false
    await expect(pay()).rejects.toThrow('temporarily unavailable')
    expect(await all('select * from orders')).toHaveLength(0)
    expect(fake.create).not.toHaveBeenCalled()
    expect(evaluateStripeConfig({ enabled:true,secretKey:'sk_live_fake',publishableKey:'pk_live_fake',
      webhookSecret:'test',deploymentEnvironment:'preview' }).available).toBe(false)
  })
})
