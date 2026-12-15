// Disposable PostgreSQL using every historical app migration. The repo's
// bootstrap supplies managed Supabase schemas/roles without a server or account.
import fs from 'node:fs/promises'
import { strict as assert } from 'node:assert'
import { it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
it.each(['staging', 'production'])('reserves, settles and prints one Telegram pickup in isolated %s mode', async (mode) => {
  const db = new PGlite({extensions:{uuid_ossp}})
  const files = (await fs.readdir('supabase/migrations')).filter(x=>x.endsWith('.sql')).sort()
  try {
   await db.exec(await fs.readFile('scripts/fixtures/offline-pos-restore/fixture.sql','utf-8'))
   for (const file of files) {
     try { await db.exec(await fs.readFile('supabase/migrations/'+file,'utf-8')); await db.exec('RESET ALL; RESET ROLE;') }
     catch(e){console.error('HISTORY FAILURE',file,e.code,e.message,e.detail,e.where,e.internalQuery,e.position); throw e}
   }
   assert(files.includes('20261215001000_bot_checkout_display_code.sql'))
   await db.exec(`SET request.jwt.claims = '{"role":"service_role","sub":"99999999-9999-4999-8999-999999999999","app_metadata":{"role":"admin"}}'; INSERT INTO auth.users(id, raw_app_meta_data) VALUES ('99999999-9999-4999-8999-999999999999','{"role":"admin"}');`)
   const ids={actor:'900101', orderItem:'ee000000-0000-4000-8000-000000000001',mod:'ee000000-0000-4000-8000-000000000002',lastEvent:'ee000000-0000-4000-8000-000000000003'}
   const q=async(sql,args=[])=>(await db.query(sql,args)).rows
   const row=async (...args)=>(await q(...args))[0]
   const require=assert.ok
   const category=(await row("insert into categories(name) values('QA only') returning id")).id
   await q("insert into menu_items(id,category_id,name,price_cents) values($1,$2,'QA rice',1200)",[ids.orderItem,category])
   const modifierGroup=(await row("insert into modifier_groups(name,min_selections,max_selections) values('Paid QA options',1,2) returning id")).id
   await q("insert into modifiers(id,modifier_group_id,name,price_delta_cents) values ($1,$2,'QA egg',200)",[ids.mod,modifierGroup])
   await q("insert into menu_item_modifier_groups(menu_item_id,modifier_group_id,is_required) values($1,$2,true)",[ids.orderItem,modifierGroup])
   const binding='a'.repeat(64)
   await db.exec("update store_settings set operating_hours=null, telegram_bot_enabled=true, pickup_enabled=true, delivery_enabled=false; SET ROLE service_role")
   await db.exec(`SET request.jwt.claims = '{"role":"service_role"}'`)
   const session=(await row("insert into bot_sessions(platform,platform_user_id,current_state,draft_key,contact_json,cart_json) values('telegram',$1,'confirming_order','staging-check',$2,$3) returning id",[ids.actor,{name:'QA Synthetic',phone:'+60100000000'},JSON.stringify([{menuItemId:ids.orderItem,name:'QA rice',priceCents:1200,quantity:1,modifiers:[{modifierId:ids.mod,name:'QA egg',priceDeltaCents:200}]}])])).id
   const claim=await row("select claim_bot_event('telegram',$1,'shell-fixture-1',$2) state",[ids.actor,ids.lastEvent])
   require(claim.state==='start','Event lease claim')
   const legacySessions=await q("insert into bot_sessions(platform,platform_user_id) values('whatsapp',$1) returning id",[ids.actor])
   require(legacySessions.length===1,'Legacy WhatsApp session for the same user ID remains independent')
   const untouched=await row("insert into orders(order_number,subtotal_cents,total_cents,source,bot_session_id) values('QA_LEGACY',100,100,'whatsapp',$1) returning id,display_code,source",[legacySessions[0].id])
   const web=await row("insert into orders(order_number,subtotal_cents,total_cents) values('QA_DEFAULT',100,100) returning display_code,source")
   require(untouched.source==='whatsapp' && web.source==='web' && [web,untouched].every(o=>/^MK-[0-9]{3,10}$/.test(o.display_code)),'Orders keep the source default and code assignment outside Telegram')
   require(!(await row("select attach_bot_pickup($1,$2,'cs_test_legacy') ok",[legacySessions[0].id,untouched.id])).ok,'Legacy WhatsApp order cannot acquire a Telegram pickup checkout')
   await assert.rejects(q('select release_bot_pickup($1,$2,null)',[legacySessions[0].id,untouched.id]),/bot_session_changed/)
   const legacy=legacySessions[0].id
   await assert.rejects(q("select claim_bot_event('whatsapp',$1,'shell-fixture-2',$2)",[ids.actor,ids.lastEvent]),/bot_event_invalid/)
   await assert.rejects(q("select reserve_bot_pickup($1,'whatsapp',$2,'staging-check',null,false,$3)",[legacy,ids.actor,ids.lastEvent]),/bot_session_changed/)
   const reserve=()=>row("select reserve_bot_pickup($1,'telegram',$2,'staging-check',null,false,$3) as result",[session,ids.actor,ids.lastEvent])
   await assert.rejects(reserve(),/bot_pickup_unbound/)
   await db.exec('RESET ROLE')
   await q('insert into telegram_pickup_installation(mode,binding) values($1,$2)',[mode,binding])
   await db.exec('SET ROLE service_role')
   const { result: order }=await reserve()
   const { result: duplicate }=await reserve()
   require((await row("select pending_order_id,current_state from bot_sessions where id=$1",[legacy])).current_state==='idle','Legacy session is unchanged')
   require(order.total_cents===1400 && duplicate.order_id===order.order_id,'One authoritative RM14 reservation')
   const pending=await row("select status,source,delivery_type,delivery_fee_cents,delivery_address_json,dispatch_status,customer_email,display_code from orders where id=$1",[order.order_id])
   require(pending.status==='pending' && pending.source==='telegram' && pending.delivery_type==='self_pickup' && pending.delivery_fee_cents===0 && pending.delivery_address_json===null && pending.dispatch_status==='not_ready' && pending.customer_email===null,'Pending pickup fulfillment policy')
   require(/^MK-[0-9]{3,10}$/.test(pending.display_code), 'Real daily order-display code is assigned')
   require((await q("select * from print_jobs where order_id=$1",[order.order_id])).length===0,'Unpaid order emits no print job')
   require((await row("select modifier_name, modifier_price_delta_cents from order_item_modifiers join order_items on order_item_id = order_items.id where order_items.order_id=$1",[order.order_id])).modifier_price_delta_cents===200,'Persisted option')
   require((await row("select attach_bot_pickup($1,$2,'cs_test_fullschema') as ok",[session,order.order_id])).ok,'Attach fake verified Stripe ID')
   await q("update orders set status='preparing', stripe_payment_intent_id='pi_fullschema' where id=$1 and status='pending' and stripe_session_id='cs_test_fullschema' and total_cents=1400",[order.order_id])
   const sessionAfter=await row('select pending_order_id,current_state,cart_json from bot_sessions where id=$1',[session])
   require(sessionAfter.pending_order_id===null && sessionAfter.current_state==='idle' && sessionAfter.cart_json.length===0,'Clear cart only after payment')
   require((await q('select * from claim_telegram_pickup_notifications($1,10)',['b'.repeat(64)])).length===0,'Wrong installation receives no notifications')
   const notices=await q('select * from claim_telegram_pickup_notifications($1,10)',[binding])
   require(notices.length===1,'One status notification is assigned to the test installation')
   const { payload }=await row('select telegram_pickup_notification_payload($1,$2,$3) payload',[binding,notices[0].id,notices[0].claim_token])
   require(payload.target===ids.actor && payload.code===pending.display_code && payload.stage==='preparing','Bound notification matches customer and order code')
   const { amount_cents, method, status }=await row("select amount_cents,method,status from payments where order_id=$1",[order.order_id])
   require(amount_cents===1400 && method==='stripe' && status==='succeeded','Actual payment ledger row')
   const paidPrints=await q("select status,job_type from print_jobs where order_id=$1 order by job_type",[order.order_id])
   require(JSON.stringify(paidPrints)===JSON.stringify([{status:'pending',job_type:'kitchen_docket'},{status:'pending',job_type:'receipt'}]),'One pending kitchen and receipt each')
   const printing=await q("select id,job_type,claim_token from claim_print_jobs('bridge',10) where order_id=$1",[order.order_id])
   require(printing.length===2,'Print bridge claims both')
   for (const j of printing) {
     require((await row("select (ack_print_job($1,true,null,$2)).status as status",[j.id,j.claim_token])).status==='printed','Print ack')
   }
   require((await q("select * from claim_print_jobs('bridge',10) where order_id=$1",[order.order_id])).length===0,'No duplicate jobs after ack')
   require(await row("select report_amount_cents, report_payment_method from sales_report_paid_orders where id=$1",[order.order_id]).then(x=>x?.report_amount_cents===1400 && x.report_payment_method==='stripe'),'Ledger-based sales report')
   require((await row('select finish_bot_event($1,true) as ok',[ids.lastEvent])).ok,'Finish event')
  } finally {await db.close()}
}, 45_000)
