// Full historical schema, actual HTTP handlers and real Stripe signature checks.
// Only loopback is opened. Supabase transport, Telegram and the Stripe account
// and checkout network methods are replaced with deterministic in-process data.
import { createServer, request } from 'node:http'
import { startStagingGateway } from './telegram-staging-gateway.mjs'
import { TELEGRAM_PICKUP_COMMANDS } from '../apps/web/src/lib/bots/telegram-commands.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, copyFile, realpath, rm } from 'node:fs/promises'
import { readFile, readdir } from 'node:fs/promises'
import { once } from 'node:events'
import { NextRequest } from 'next/server'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { afterAll, beforeAll, beforeEach, afterEach, it, vi, expect } from 'vitest'
import { clientFor } from './fixtures/bot-pickup-db.mjs'
import Stripe from 'stripe'

const f = vi.hoisted(() => ({
  staff:'22000000-0000-4000-8000-000000000043', tasks:[], actor: 990101, account: 'acct_StagingOnly', token: '500101:' + 'X'.repeat(32),
  telegram: 'T'.repeat(48), worker: 'W'.repeat(48), signing: 'whsec_offline_only',
  out: [], checkout: null, created: 0, replyCode: 200, retrieveTimeouts: 0, email: vi.fn(), dispatch: vi.fn(),
}))
vi.mock('@/lib/validators/env', () => ({ env: {
  TELEGRAM_BOT_TOKEN: f.token, TELEGRAM_WEBHOOK_SECRET: f.telegram,
  STRIPE_ENABLED: true, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
  STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: f.signing,
} }))
vi.mock('@/lib/admin/require-role',()=>({requireRole:async()=>({
  user:{id:f.staff,app_metadata:{role:'cashier'}},supabase:clientFor(db),
})}))
vi.mock('@/lib/grabfood/schedule',()=>({scheduleAfterResponse:task=>f.tasks.push(task)}))
vi.mock('@/lib/supabase/server',()=>({getServiceClient:()=>clientFor(db)}))
vi.mock('@supabase/ssr', () => ({ createServerClient: () => clientFor(db) }))
vi.mock('@/lib/services/order-fulfillment', () => ({ fulfillDeliveryOrder: f.dispatch }))
vi.mock('@/lib/notifications/shipping-emails', () => ({ sendOrderConfirmationEmail: f.email }))
vi.mock('stripe', async importOriginal => {
  const { default: Real } = await importOriginal()
  return { default: class extends Real {
    constructor(...args) {
      super(...args)
      this.accounts.retrieveCurrent = async () => ({ id: f.account })
      this.checkout.sessions.create = async (body, opts) => {
        expect(opts.idempotencyKey).toBe('bot-pickup:' + body.metadata.order_id)
        expect(body.line_items[0].price_data.unit_amount).toBe(1400)
        const ticket = await row('select display_code from orders where id=$1', [body.metadata.order_id])
        expect(body.line_items[0].price_data.product_data.name).toBe('Mad Krapow pickup ' + ticket.display_code)
        expect(body.metadata.bot_pickup).toBe('telegram_v1')
        expect(body.success_url).toBe('https://stage.invalid/bot-payment/success')
        f.created++
        f.checkout = { id: 'cs_test_joined', mode: 'payment', payment_status: 'unpaid', status: 'open',
          amount_total: 1400, livemode: false, currency: 'myr', url: 'https://checkout.stripe.com/c/pay/cs_test_joined',
          metadata: body.metadata }
        return f.checkout
      }
      this.checkout.sessions.retrieve = async id => {
        expect(id).toBe(f.checkout.id)
        if (f.retrieveTimeouts > 0) {
          f.retrieveTimeouts--
          throw Error('Synthetic payment processor timeout')
        }
        return f.checkout
      }
      this.checkout.sessions.expire = async () => { f.checkout.status='expired'; return f.checkout }
    }
  } }
})
import { POST as merchantStatus } from '@/app/api/admin/orders/[id]/status/route'
import { loadPrintOrder } from '@/lib/printing/order-loader'
import { buildReceipt, buildKitchenDocket, renderJob } from '@/lib/printing/jobs'
import { POST as tg } from '@/app/api/bots/telegram/webhook/route'
import { POST as stripe } from '@/app/api/webhooks/stripe/route'
import { POST as notify } from '@/app/api/cron/telegram-pickup/notify/route'
import { POST as reconcile } from '@/app/api/cron/telegram-pickup/reconcile/route'
import { POST as health } from '@/app/api/cron/telegram-pickup/health/route'
import { telegramPickupBinding } from '@/lib/bots/telegram-deployment'

const routes = {
  '/api/bots/telegram/webhook':tg, '/api/webhooks/stripe':stripe,
  '/api/cron/telegram-pickup/notify':notify, '/api/cron/telegram-pickup/reconcile':reconcile,
  '/api/cron/telegram-pickup/health':health,
}
const config = {
  NEXT_PUBLIC_URL:'https://stage.invalid', TELEGRAM_PICKUP_APP_ORIGIN:'https://stage.invalid',
  NEXT_PUBLIC_SUPABASE_URL:'https://test-db.invalid', TELEGRAM_PICKUP_DB_ORIGIN:'https://test-db.invalid',
  VERCEL_ENV:'preview', BOT_PICKUP_PILOT:'false', TELEGRAM_PICKUP_MODE:'staging',
  TELEGRAM_PICKUP_ENABLE_HOSTED: 'true', VERCEL_GIT_COMMIT_REF: 'telegram-staging-fixture',
  TELEGRAM_PICKUP_VERCEL_GIT_REF: 'telegram-staging-fixture',
  TELEGRAM_PICKUP_BOT_USERNAME:'synthetic_staging_bot',
  TELEGRAM_PICKUP_BOT_ID:'500101', TELEGRAM_PICKUP_ACCESS:'invite', TELEGRAM_PICKUP_PAUSED:'false',
  TELEGRAM_PICKUP_INSTRUCTIONS:'Collect at the test counter.', TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID:f.account,
  TELEGRAM_BOT_TOKEN:f.token, TELEGRAM_WEBHOOK_SECRET:f.telegram,
  TELEGRAM_ALLOWED_USER_IDS:String(f.actor), TELEGRAM_PICKUP_WORKER_SECRET:f.worker,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:'pk_test_fixture', STRIPE_SECRET_KEY:'sk_test_fixture',
  STRIPE_WEBHOOK_SECRET:f.signing, STRIPE_ENABLED:'true', SUPABASE_SERVICE_ROLE_KEY:'fixture',
}
let db, server, origin, updateId, gateway, directory
const all = async (sql,values=[]) => (await db.query(sql,values)).rows
const row = async (sql,values) => (await all(sql,values))[0]
const localFetch = globalThis.fetch
const worker = suffix => localFetch(origin+'/api/cron/telegram-pickup/'+suffix,
  { method:'POST',headers:{authorization:'Bearer '+f.worker} })

beforeAll(async () => {
  db=new PGlite({extensions:{uuid_ossp}})
  await db.exec(await readFile('scripts/fixtures/offline-pos-restore/fixture.sql','utf8'))
  for (const name of (await readdir('supabase/migrations')).filter(x=>x.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/'+name,'utf8'))
    await db.exec('RESET ALL; RESET ROLE;')
  }
  await all('insert into auth.users(id) values ($1)',[f.staff])
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({role:'service_role'})])
  await db.exec("set role service_role; update categories set is_active=false")
  const category = await row("insert into categories(name) values('Rice plates') returning id")
  const dish = await row("insert into menu_items(name,price_cents,category_id) values('Krapow rice',1200,$1) returning id",[category.id])
  const group = await row("insert into modifier_groups(name,min_selections,max_selections) values('Choices',2,2) returning id")
  await all("insert into modifiers(name,price_delta_cents,modifier_group_id) values ('Mild',0,$1),('Fried egg',200,$1)",[group.id])
  await all("insert into menu_item_modifier_groups(menu_item_id,modifier_group_id,is_required) values ($1,$2,true)",[dish.id,group.id])
  server=createServer(async (req,res)=>{
    try {
      const chunks=[]
      for await(const chunk of req) chunks.push(chunk)
      const event=new NextRequest(origin+req.url,{method:'POST',headers:req.headers,body:Buffer.concat(chunks)})
      const merchantId=/^\/api\/admin\/orders\/([a-f0-9-]+)\/status$/.exec(req.url)?.[1]
      const response=merchantId
        ? await merchantStatus(event,{params:Promise.resolve({id:merchantId})})
        : await routes[req.url](event)
      for(const job of f.tasks.splice(0))await job()
      res.writeHead(response.status,{'content-type':'application/json'})
      res.end(await response.text())
    } catch { res.writeHead(500);res.end('{}') }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  origin='http://127.0.0.1:'+server.address().port
},45_000)
afterAll(async()=>{server?.close();server?.closeAllConnections();await db?.close()})
beforeEach(async()=>{
  vi.clearAllMocks()
  for(const [key,value] of Object.entries(config))vi.stubEnv(key,value)
  const hours = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(k=>[k,{open:'00:00',close:'23:59'}]))
  // Avoid the last minute of the day while retaining the DB's actual clock.
  if(new Date().toISOString().substring(11,16)==='15:59')vi.setSystemTime(new Date(Date.now()-60_000))
  await db.exec('reset role; truncate orders,customers,bot_sessions,bot_event_receipts,telegram_pickup_installation cascade')
  await all("insert into telegram_pickup_installation(mode,binding) values('staging',$1)",[telegramPickupBinding()])
  await db.exec('set role service_role')
  await all('update store_settings set pickup_enabled=true,delivery_enabled=false,telegram_bot_enabled=true,telegram_kitchen_group_chat_id=null,kitchen_lead_minutes=16,operating_hours=$1',[hours])
  await db.exec("delete from menu_items where name like 'T4 %';delete from categories where name like 'T4 %'")
  f.out=[];f.checkout=null;f.created=0;f.replyCode=200;f.retrieveTimeouts=0;updateId=200
  f.photoBehavior='ack';f.photoAttempts=0
  vi.stubGlobal('fetch',async(url,init)=>{
    if(url===origin+'/api/bots/telegram/webhook')return localFetch(url,init)
    if(!String(url).startsWith('https://api.telegram.org/bot'+f.token+'/'))throw Error('Unexpected external request')
    if(url.endsWith('/sendPhoto')){
      f.photoAttempts++
      const body=init.body
      const photo=body instanceof FormData
        ? {caption:body.get('caption'),reply_markup:JSON.parse(body.get('reply_markup')),
          chat_id:Number(body.get('chat_id')),size:body.get('photo').size,mime:body.get('photo').type}
        : JSON.parse(body)
      if(f.photoBehavior==='rejected')return Response.json({ok:false,error_code:400},{status:400})
      f.out.push(photo)
      if(f.photoBehavior==='lost')throw Error('Lost acknowledgement')
    }
    if(url.endsWith('/sendMessage')){
      f.out.push(JSON.parse(init.body))
      if(f.replyCode!==200)return Response.json({ok:false,error_code:f.replyCode,parameters:{retry_after:76}},{status:f.replyCode})
    }
    return Response.json({ok:true,result:{message_id:f.out.length+1}})
  })
})
afterEach(async()=>{
  if(gateway){
    const closed=once(gateway,'close')
    gateway.close();gateway.closeAllConnections();await closed;gateway=undefined
  }
  if(directory){await rm(directory,{recursive:true,force:true});directory=undefined}
  vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers()
})

// Exercise the real ingress and handler on ephemeral loopback ports. No
// listener on a public/LAN interface and no Telegram, Stripe or DB network.
async function throughIngress(payload){
  const wire=JSON.stringify(payload)
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:gateway.address().port,path:'/api/bots/telegram/webhook',
      method:'POST',headers:{host:'stage.invalid','content-type':'application/json',
        'content-length':Buffer.byteLength(wire),'x-telegram-bot-api-secret-token':f.telegram}},res=>{
      const parts=[]
      res.on('data',chunk=>parts.push(chunk))
      res.on('end',()=>resolve({status:res.statusCode,text:async()=>Buffer.concat(parts).toString()}))
    })
    req.once('error',reject)
    req.end(wire)
  })
}
async function macRehearsal(){
  const runtime={VERCEL_ENV:undefined,VERCEL:undefined,VERCEL_URL:undefined,NODE_ENV:'test',
    TELEGRAM_PICKUP_MAC_STAGING:'true',TELEGRAM_PICKUP_LOCAL_ORIGIN:'http://127.0.0.1:55330',
    NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:55321',TELEGRAM_PICKUP_DB_ORIGIN:'http://127.0.0.1:55321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY:'unused-local-fixture',TELEGRAM_PICKUP_BOT_USERNAME:'synthetic_rehearsal_bot',
    TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME:'synthetic_rehearsal_bot',TELEGRAM_PICKUP_ENABLE_HOSTED:undefined,
    TELEGRAM_PICKUP_VERCEL_GIT_REF:undefined,VERCEL_GIT_COMMIT_REF:undefined,
    LALAMOVE_ENABLED:'false',BILLPLZ_ENABLED:'false',HUBBOPOS_ENABLED:'false',GRABFOOD_ENABLED:'false'}
  for(const [key,value] of Object.entries(runtime))vi.stubEnv(key,value)
  const binding=telegramPickupBinding()
  expect(binding).toMatch(/^[0-9a-f]{64}$/)
  await db.exec('reset role')
  try{await all("update telegram_pickup_installation set binding=$1",[binding])}
  finally{await db.exec('set role service_role')}
  const dish=await row("select id from menu_items where name='Krapow rice'")
  directory=await realpath(await mkdtemp(join(tmpdir(),'tg-catalogue-')))
  await copyFile('apps/web/public/hero-wok-kra-pao.jpg',join(directory,dish.id+'.jpg'))
  vi.stubEnv('TELEGRAM_CATALOGUE_ASSET_DIR',directory)
  gateway=startStagingGateway({upstreamPort:server.address().port,listenPort:0,
    publicOrigin:config.NEXT_PUBLIC_URL,secret:f.telegram})
  await once(gateway,'listening')
}

async function incoming(textOrButton,status=200,repeat=false) {
  if(!repeat)updateId++
  const from={id:f.actor,first_name:'QA'},message={message_id:updateId,chat:{id:f.actor,type:'private'},from}
  const body={update_id:updateId}
  if(typeof textOrButton==='string')body.message={...message,text:textOrButton}
  else body.callback_query={from,message,id:'cb'+updateId,data:textOrButton.callback_data}
  const r=gateway?await throughIngress(body):await localFetch(origin+'/api/bots/telegram/webhook',{method:'POST',
    headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':f.telegram},body:JSON.stringify(body)})
  expect(r.status,await r.text()).toBe(status)
  return f.out.at(-1)
}
const find = pattern => f.out.at(-1)?.reply_markup?.inline_keyboard?.flat()?.find(b=>pattern.test(b.text))
const choose = async pattern => {
  const button=find(pattern)
  expect(button,JSON.stringify(f.out.at(-1))).toBeDefined()
  return incoming(button)
}
async function orderUntilConfirmation(){
  await incoming('/start');await choose(/browse.*menu/i);await choose(/rice plates/i);await choose(/krapow rice/i)
  await choose(/^mild/i);await choose(/^fried egg/i)
  if(find(/^(?:done$|add to cart)/i))await choose(/^(?:done$|add to cart)/i)
  await choose(/view cart/i);await choose(/checkout/i)
  await incoming('QA customer +60100000000')
  return find(/confirm.+pay/i)
}
async function checkout(){
  const button=await orderUntilConfirmation()
  expect(button,JSON.stringify(f.out.at(-1))).toBeTruthy()
  await incoming(button)
  expect(f.created,JSON.stringify(f.out.at(-1))).toBe(1)
  expect(f.checkout.metadata.pilot_binding).toBe(telegramPickupBinding())
  const order=await row('select * from orders')
  expect(order).toMatchObject({source:'telegram',delivery_type:'self_pickup',delivery_fee_cents:0,
    status:'pending',total_cents:1400,delivery_address_json:null,dispatch_status:'not_ready'})
  expect(order.display_code).toMatch(/^MK-\d+$/)
  expect(f.out.at(-1).text).toContain(order.display_code)
  expect(await all('select id from print_jobs')).toEqual([])
  return order
}
function paid(){Object.assign(f.checkout,{status:'complete',payment_status:'paid',payment_intent:'pi_offline'})}
async function event(type='checkout.session.completed'){
  const payload=JSON.stringify({id:'evt_staging',object:'event',type,livemode:false,data:{object:f.checkout}})
  const signature=new Stripe('sk_test_fixture').webhooks.generateTestHeaderString({payload,secret:f.signing})
  const r=await localFetch(origin+'/api/webhooks/stripe',{method:'POST',
    headers:{'content-type':'application/json','stripe-signature':signature},body:payload})
  expect(r.status,await r.text()).toBe(200)
}
async function asOwner(sql) {
  await db.exec('reset role')
  try{return await all(sql)}finally{await db.exec('set role service_role')}
}

it('keeps one paid pickup during pause, retries one alert, shows Ready then Collected and never dispatches',async()=>{
  const order=await checkout()
  vi.stubEnv('TELEGRAM_PICKUP_PAUSED','true')
  await db.exec('update store_settings set pickup_enabled=false,telegram_bot_enabled=false')
  const existing=await incoming('/pay')
  expect(existing.text).toContain(order.display_code)
  expect(f.created).toBe(1)
  expect((await incoming('/status')).text).toMatch(/awaiting payment/i)
  const before=f.out.length
  await event() // async payment still pending
  expect(await all('select * from payments')).toHaveLength(0)
  paid();await event();await event()
  expect(f.out).toHaveLength(before)
  expect(await all('select method,amount_cents from payments')).toEqual([{method:'stripe',amount_cents:1400}])
  expect(await all('select report_payment_method,report_amount_cents from sales_report_paid_orders')).toEqual([
    {report_payment_method:'stripe',report_amount_cents:1400}])
  expect(await all('select job_type from print_jobs order by job_type')).toEqual([
    {job_type:'kitchen_docket'},{job_type:'receipt'}])
  expect((await row('select cart_json from bot_sessions')).cart_json).toEqual([])
  expect((await row('select dispatch_status from orders')).dispatch_status).toBe('not_ready')
  expect(f.email).not.toHaveBeenCalled();expect(f.dispatch).not.toHaveBeenCalled()
  expect((await incoming('/status')).text).toContain('#'+order.display_code+' — Preparing')
  f.replyCode=429
  expect(await (await worker('notify')).json()).toMatchObject({claimed:1,deferred:1})
  expect(await (await worker('notify')).json()).toMatchObject({claimed:0})
  const [retry]=await asOwner("select due_at>now()+interval '60 seconds' as deferred from telegram_pickup_outbox")
  expect(retry.deferred).toBe(true)
  await asOwner("update telegram_pickup_outbox set due_at=now()-interval '1 second'")
  f.replyCode=200
  expect(await (await worker('notify')).json()).toMatchObject({sent:1})
  expect(f.out.at(-1).text).toContain(order.display_code)
  expect(f.out.at(-1).text).toContain('16 minutes')
  expect(await (await worker('notify')).json()).toMatchObject({claimed:0})
  await db.exec("update orders set status='ready'")
  expect(await (await worker('notify')).json()).toMatchObject({sent:1})
  expect(f.out.at(-1).text).toMatch(/Ready for pickup.+MK-/)
  expect(f.out.at(-1).text).toContain('test counter')
  await db.exec("update orders set status='delivered'")
  expect(await (await worker('notify')).json()).toMatchObject({sent:1})
  expect(f.out.at(-1).text).toMatch(/collected/i)
  expect((await incoming('/status')).text).toContain('Collected')
  expect((await worker('health')).status).toBe(200)
  expect(await all('select * from orders')).toHaveLength(1)
},20_000)

it('reconciles a missed paid callback once; pending kitchen and customer notices never arrive after Ready',async()=>{
  vi.stubEnv('TELEGRAM_PICKUP_KITCHEN_CHAT_ID','-50155')
  await db.exec("update store_settings set telegram_kitchen_group_chat_id='-50155'")
  await checkout()
  await db.exec("update orders set created_at=now()-interval '5 minutes'")
  paid()
  expect(await (await worker('reconcile')).json()).toMatchObject({paid:1,inspected:1})
  expect(await (await worker('reconcile')).json()).toMatchObject({inspected:0})
  await event()
  expect(await asOwner('select * from telegram_pickup_outbox')).toHaveLength(2)
  await db.exec("update orders set status='ready'")
  expect(await (await worker('notify')).json()).toMatchObject({sent:1,claimed:1})
  expect(f.out.at(-1).text).toContain('Ready for pickup')
  expect(await all('select * from payments')).toHaveLength(1)
},20_000)

it('holds unexpected recipients for operators, keeps an approved kitchen recipient and respects the lease token',async()=>{
  vi.stubEnv('TELEGRAM_PICKUP_KITCHEN_CHAT_ID','-50155')
  await db.exec("update store_settings set telegram_kitchen_group_chat_id='-50155'")
  await checkout();paid();await event()
  vi.stubEnv('TELEGRAM_ALLOWED_USER_IDS','999999')
  const before=f.out.length
  const r=await worker('notify')
  expect(r.status).toBe(503)
  expect(await r.json()).toMatchObject({claimed:2,sent:1,failed:1})
  expect(f.out).toHaveLength(before+1)
  expect(f.out.at(-1)).toMatchObject({chat_id:'-50155'})
  expect(f.out.at(-1).text).toMatch(/Krapow rice/)
  expect(f.out.at(-1).text).toMatch(/Fried egg/)
  const health=await worker('health')
  expect(health.status).toBe(503)
  expect(await health.json()).toMatchObject({failed_notices:1})
  expect(await (await worker('notify')).json()).toMatchObject({claimed:0})
},20_000)

it('expires an old unlinked reservation while paused with no print or payment',async()=>{
  await checkout()
  await db.exec("update orders set created_at=now()-interval '35 minutes',stripe_session_id=null")
  vi.stubEnv('TELEGRAM_PICKUP_PAUSED','true')
  expect(await (await worker('reconcile')).json()).toMatchObject({released:1})
  await asOwner("update telegram_pickup_orders set issue_code='payment_needs_review',issue_at=now()")
  const before = await asOwner('select * from telegram_pickup_orders')
  const notices = await asOwner('select * from telegram_pickup_outbox')
  f.checkout.status='expired'
  await event('checkout.session.expired')
  await event('checkout.session.expired')
  expect(await row('select status,stripe_session_id from orders')).toEqual({status:'cancelled',stripe_session_id:null})
  expect(await asOwner('select * from telegram_pickup_orders')).toEqual(before)
  expect(await asOwner('select * from telegram_pickup_outbox')).toEqual(notices)
  expect(await all('select * from payments')).toHaveLength(0)
  expect(await all('select * from print_jobs')).toHaveLength(0)
  expect((await row('select cart_json from bot_sessions')).cart_json).toHaveLength(1)
},20_000)

it('clears only processor downtime after an ordinary open unpaid checkout read',async()=>{
  await checkout()
  await db.exec("update orders set created_at=now()-interval '5 minutes'")
  f.retrieveTimeouts=1
  expect(await (await worker('reconcile')).json()).toMatchObject({ok:false,alerts:[{reason:'processor-unavailable'}]})
  expect(await asOwner('select issue_code from telegram_pickup_orders')).toEqual([{issue_code:'processor_unavailable'}])
  const unhealthy=await worker('health')
  expect(unhealthy.status).toBe(503)
  expect(await unhealthy.json()).toMatchObject({payment_issues:1})
  expect(await (await worker('reconcile')).json()).toMatchObject({inspected:0})
  await asOwner("update telegram_pickup_orders set checked_at=now()-interval '71 seconds'")
  expect(await (await worker('reconcile')).json()).toMatchObject({ok:true,inspected:1,pending:1,alerts:[]})
  expect(await asOwner('select issue_code,issue_at from telegram_pickup_orders')).toEqual([{issue_code:null,issue_at:null}])
  const healthy=await worker('health')
  expect(healthy.status).toBe(200)
  expect(await healthy.json()).toMatchObject({payment_issues:0})
  await asOwner("update telegram_pickup_orders set issue_code='link_mismatch',issue_at=now(),checked_at=null")
  const issue=await asOwner('select issue_code,issue_at from telegram_pickup_orders')
  f.retrieveTimeouts=1
  expect(await (await worker('reconcile')).json()).toMatchObject({ok:false,alerts:[{reason:'processor-unavailable'}]})
  expect(await asOwner('select issue_code,issue_at from telegram_pickup_orders')).toEqual(issue)
  await asOwner("update telegram_pickup_orders set checked_at=now()-interval '71 seconds'")
  expect(await (await worker('reconcile')).json()).toMatchObject({ok:true,inspected:1,pending:1,alerts:[]})
  expect(await asOwner('select issue_code,issue_at from telegram_pickup_orders')).toEqual(issue)
  expect((await worker('health')).status).toBe(503)
  expect(await row(`select
    has_function_privilege('anon','public.clear_telegram_pickup_processor_issue(uuid,text)','EXECUTE') as anon,
    has_function_privilege('authenticated','public.clear_telegram_pickup_processor_issue(uuid,text)','EXECUTE') as authenticated,
    has_function_privilege('service_role','public.clear_telegram_pickup_processor_issue(uuid,text)','EXECUTE') as service_role
  `)).toEqual({anon:false,authenticated:false,service_role:true})
},20_000)

it.each(['checkout.session.expired','checkout.session.async_payment_failed'])('returns the unpaid cart on %s, including replay',async(type)=>{
  await checkout()
  f.checkout.status=type.endsWith('expired')?'expired':'complete'
  await event(type);await event(type)
  expect((await row('select status from orders')).status).toBe('cancelled')
  expect((await row('select cart_json from bot_sessions')).cart_json).toHaveLength(1)
  expect(await all('select * from print_jobs')).toHaveLength(0)
  expect(await all('select * from payments')).toHaveLength(0)
},20_000)

it('does not charge after closing or while paused, and does not accept a mismatched installation',async()=>{
  const button=await orderUntilConfirmation()
  await db.exec("update store_settings set operating_hours='{}'")
  await incoming(button)
  expect(f.out.at(-1).text).toMatch(/closed/i)
  vi.stubEnv('TELEGRAM_PICKUP_PAUSED','true')
  await incoming(button)
  expect(f.out.at(-1).text).toMatch(/pause|unavailable/i)
  expect(f.created).toBe(0)
  expect(await all('select id from orders')).toHaveLength(0)
  await asOwner('delete from telegram_pickup_installation')
  await incoming('/status',503)
  expect((await worker('notify')).status).toBe(503)
},20_000)

it.each([
  ['TELEGRAM_PICKUP_ENABLE_HOSTED', undefined],
  ['VERCEL_GIT_COMMIT_REF', 'feature/unapproved-fixture'],
  ['NEXT_PHASE', 'phase-production-build'],
])('does not process a webhook or worker in a disallowed hosted environment (%s)', async (key, value) => {
  vi.stubEnv(key, value)
  await incoming('/start', 503)
  expect((await worker('health')).status).toBe(503)
  expect(f.out).toHaveLength(0)
  expect(f.created).toBe(0)
  expect(await all('select id from bot_sessions')).toHaveLength(0)
})

it('retains roles, claims one notice at a time and refuses a stale acknowledgement',async()=>{
  for(const role of ['anon','authenticated','service_role']){
    const p=await row("select has_table_privilege($1,'public.telegram_pickup_outbox','SELECT') as direct, has_function_privilege($1,'public.claim_telegram_pickup_notifications(text,integer)','EXECUTE') as claim",[role])
    expect(p).toEqual({direct:false,claim:role==='service_role'})
  }
  await checkout();paid();await event()
  const binding=telegramPickupBinding()
  const query='select * from claim_telegram_pickup_notifications($1,4)'
  const first=await row(query,[binding])
  expect(await all(query,[binding])).toEqual([])
  await asOwner("update telegram_pickup_outbox set lease_until=now()-interval '1 minute'")
  const fresh=await row(query,[binding])
  expect(fresh.attempt).toBe(2)
  expect(fresh.claim_token).not.toBe(first.claim_token)
  const finish="select finish_telegram_pickup_notification($1,$2,$3,'sent',0) as ok"
  expect(await row(finish,[binding,first.id,first.claim_token])).toEqual({ok:false})
  expect(await row(finish,[binding,fresh.id,fresh.claim_token])).toEqual({ok:true})
},20_000)


it('keeps an unresolved recipient issue visible after signed payment and replay',async()=>{
  await checkout()
  await db.exec("update customers set telegram_id='990303'")
  paid();await event();await event()
  expect(await all('select * from payments')).toHaveLength(1)
  expect(await asOwner('select issue_code from telegram_pickup_orders')).toEqual([{issue_code:'recipient_mismatch'}])
  expect((await worker('health')).status).toBe(503)
  expect(await (await worker('notify')).json()).toMatchObject({claimed:0})
},20_000)

it('takes a private photo-card order through gateway → commands → Stripe → Ready → Collected',async()=>{
  await macRehearsal()
  const command = name => incoming('/'+TELEGRAM_PICKUP_COMMANDS.find(c=>c.command===name).command)
  await command('menu');await choose(/rice plates/i);await choose(/krapow rice/i)
  expect(f.out.at(-1)).toMatchObject({chat_id:f.actor,mime:'image/jpeg'})
  expect(f.out.at(-1).size).toBeGreaterThan(1000)
  expect(f.out.at(-1).caption).toContain('Krapow rice · RM 12.00')
  expect(f.out.at(-1).caption).toContain('Choose 2')
  expect(find(/^add to cart/i)).toBeUndefined()
  await choose(/^mild/i)
  const snapshot = await row('select draft_key,draft_modifiers,selected_item_id from bot_sessions')
  for(const name of ['menu','status','cart','help']) await command(name)
  expect(await row('select draft_key,draft_modifiers,selected_item_id from bot_sessions')).toEqual(snapshot)
  await choose(/^resume selection/i)
  await choose(/^fried egg/i)
  const add=find(/^add to cart.*14\.00/i)
  expect(add).toBeDefined()
  await incoming(add);await incoming(add,200,true);await incoming(add)
  expect((await row('select cart_json from bot_sessions')).cart_json).toHaveLength(1)
  await command('cart');await choose(/continue to pickup/i);await incoming('QA buyer +60100000000')
  await command('help');await choose(/^resume selection/i);await choose(/confirm.+pay/i)
  expect(f.created).toBe(1)
  for(const name of ['menu','status','help','cart'])await command(name)
  expect(find(/resume payment/i)).toBeDefined()
  expect(find(/cancel pending checkout/i)).toBeDefined()
  expect(f.created).toBe(1)
  expect(f.photoAttempts).toBe(1)
  const {id,display_code:code}=await row('select id,display_code from orders')
  paid();await event();await event()
  expect((await all('select * from orders'))).toHaveLength(1)
  expect(await all('select method,amount_cents from payments')).toEqual([{method:'stripe',amount_cents:1400}])
  expect(await all('select report_amount_cents from sales_report_paid_orders')).toEqual([{report_amount_cents:1400}])
  expect(await all('select job_type from print_jobs order by job_type')).toEqual([{job_type:'kitchen_docket'},{job_type:'receipt'}])
  expect(await all('select * from order_item_modifiers')).toHaveLength(2)
  expect(f.dispatch).not.toHaveBeenCalled()
  const printable=await loadPrintOrder(clientFor(db),id)
  expect(printable).toMatchObject({displayCode:code,source:'telegram',totalCents:1400,hasSucceededPayment:true})
  const receipt=buildReceipt(printable,{storeName:'Synthetic pickup',taxRatePercent:0})
  const kitchen=buildKitchenDocket(printable)
  for(const job of [receipt,kitchen]){
    const bytes=Buffer.from(renderJob(job)).toString('latin1')
    for(const expected of [code,'Krapow rice','Mild','Fried egg'])expect(bytes).toContain(expected)
    expect(bytes).not.toContain('REPRINT')
  }
  // Merchant Android's actual action for a collected self-pickup is
  // ready -> delivered. Use that POST, not a direct status update.
  for(const [state,label] of [['preparing','Preparing'],['ready','Ready'],['delivered','Collected']]){
    if(state!=='preparing'){
      const postStatus=async()=>await (await localFetch(origin+'/api/admin/orders/'+id+'/status',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({status:state}),
      })).json()
      expect(await postStatus()).toMatchObject({success:true,status:state})
      expect(await postStatus()).toMatchObject({success:true,already:true,status:state})
    }
    expect(await (await worker('notify')).json()).toMatchObject({claimed:1,sent:1})
    expect(f.out.at(-1).text).toContain(code)
    const stateMessage=(await command('status')).text
    expect(stateMessage).toContain(code)
    expect(stateMessage).toContain(label)
  }
  for(const message of f.out){
    for(const b of message.reply_markup?.inline_keyboard?.flat()??[]){
      if(b.callback_data)expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64)
    }
  }
},30000)

it.each(['lost','rejected'])('recovers %s photo response without adding the dish or retrying the photo',async(behavior)=>{
  await macRehearsal()
  await incoming('/menu');await choose(/rice plates/i)
  const card=find(/krapow rice/i)
  f.photoBehavior=behavior
  if(behavior==='lost'){
    await incoming(card,503)
    await incoming(card,200,true)
  }else await incoming(card)
  expect(f.photoAttempts).toBe(1)
  expect(f.out.at(-1).text).toContain('Choose 2')
  expect(find(/^mild/i)).toBeDefined()
  expect((await row('select cart_json from bot_sessions')).cart_json).toEqual([])
  expect(f.created).toBe(0)
},20000)

it('reaches every available item across pages, hides sold-out dishes, and requires confirmation to replace a draft',async()=>{
  const category=await row("insert into categories(name) values('T4 sides') returning id")
  for(let i=0;i<11;i++){
    await all('insert into menu_items(name,price_cents,category_id,is_available,sort_order,image_url) values ($1,$2,$3,$4,$5,$6)',
      ['T4 Side '+i,200+i,category.id,i<10,i,'https://cdn.invalid/public/sides/'+i+'.jpg'])
  }
  vi.stubEnv('TELEGRAM_CATALOGUE_IMAGE_BASE_URL','https://cdn.invalid/public/sides/')
  await incoming('/menu');await choose(/T4 sides/i)
  const items=()=>f.out.at(-1).reply_markup.inline_keyboard.flat().filter(b=>b.callback_data?.startsWith('item:'))
  const dishes=items()
  await choose(/^next/i);dishes.push(...items())
  expect(new Set(dishes.map(b=>b.callback_data)).size).toBe(10)
  expect(dishes.some(b=>b.text.includes('T4 Side 10'))).toBe(false)
  for(const [i,button] of dishes.entries()){
    await incoming(button)
    expect(f.out.at(-1).caption).toContain('T4 Side '+i+' · RM 2.0'+i)
    expect(f.out.at(-1).photo).toBe('https://cdn.invalid/public/sides/'+i+'.jpg')
    await choose(/^add to cart/i)
  }
  await incoming('/menu');await choose(/rice plates/i);await choose(/krapow rice/i)
  await choose(/^mild/i)
  await incoming(dishes[0])
  const replace=find(/replace unfinished/i)
  expect(replace).toBeDefined()
  expect(Buffer.byteLength(replace.callback_data)).toBeLessThanOrEqual(64)
  await choose(/resume selection/i);await choose(/fried egg/i)
  await incoming(replace)
  expect((await row('select draft_modifiers from bot_sessions')).draft_modifiers).toHaveLength(2)
  await incoming(dishes[0]);await choose(/replace unfinished/i)
  expect(find(/^add to cart/i)).toBeDefined()
  expect((await row('select cart_json from bot_sessions')).cart_json).toHaveLength(10)
  await all("update menu_items set is_available=false where name='T4 Side 9'")
  await incoming(dishes[9])
  expect(f.out.at(-1).text).toContain('no longer available')
  expect(f.created).toBe(0)
},30000)
