import { describe, expect, it, vi } from 'vitest'
import { manageTelegramPickup } from './setup-telegram-pickup.ts'
import { hostedTelegramProfile } from '../apps/web/src/lib/bots/telegram-profile.ts'

// Fictitious IDs and keys; all HTTP calls here use an injected in-memory transport.
const env = {
  NEXT_PUBLIC_URL: 'https://qa.invalid', TELEGRAM_PICKUP_APP_ORIGIN: 'https://qa.invalid',
  NEXT_PUBLIC_SUPABASE_URL: 'https://db.invalid', TELEGRAM_PICKUP_DB_ORIGIN: 'https://db.invalid',
  VERCEL_ENV: 'preview', BOT_PICKUP_PILOT: 'false', TELEGRAM_PICKUP_MODE: 'staging',
  TELEGRAM_PICKUP_ENABLE_HOSTED: 'true', VERCEL_GIT_COMMIT_REF: 'telegram-staging-fixture',
  TELEGRAM_PICKUP_VERCEL_GIT_REF: 'telegram-staging-fixture',
  TELEGRAM_PICKUP_BOT_ID: '505505', TELEGRAM_PICKUP_ACCESS: 'invite',
  TELEGRAM_PICKUP_BOT_USERNAME: 'fictitious_bot', TELEGRAM_PICKUP_INSTRUCTIONS: 'Test counter',
  TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID: 'acct_NotAnAccount', TELEGRAM_BOT_TOKEN: '505505:' + 't'.repeat(32),
  TELEGRAM_WEBHOOK_SECRET: 'T'.repeat(32), TELEGRAM_PICKUP_WORKER_SECRET: 'W'.repeat(32),
  TELEGRAM_ALLOWED_USER_IDS: '901090', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
  STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', SUPABASE_SERVICE_ROLE_KEY: 'fixture',
}
const url = env.NEXT_PUBLIC_URL + '/api/bots/telegram/webhook'
const local = hostedTelegramProfile(env)
function transport(changes = {}) {
  let current = changes.webhook ?? ''
  return vi.fn(async (u, init) => {
    expect(init.redirect).toBe('error')
    const method = u.split('/').at(-1)
    if (method === 'account') return Response.json({ id: changes.account ?? local.account })
    if (method === 'health') return Response.json({ ok: true, binding: local.binding, mode: local.mode,
      access: 'invite', paused: changes.paused ?? true, newOrdersEnabled: false })
    if (method === 'getMe') return Response.json({ ok: true, result: {
      id: Number(local.bot), is_bot: true, username: changes.username ?? env.TELEGRAM_PICKUP_BOT_USERNAME,
    } })
    if (method === 'getWebhookInfo') return Response.json({ ok: true, result: {
      url: current, allowed_updates: ['message', 'callback_query'], pending_update_count: 0,
    } })
    if (method === 'setWebhook') {
      const request = JSON.parse(init.body)
      expect(request).toEqual({ url, secret_token: env.TELEGRAM_WEBHOOK_SECRET,
        drop_pending_updates: false, allowed_updates: ['message', 'callback_query'] })
      if (!changes.noSave) current = request.url
      return Response.json({ ok: true, result: true })
    }
    throw Error('Unexpected route')
  })
}
const writes = t => t.mock.calls.filter(([u]) => u.endsWith('/setWebhook')).length

describe('Hosted pickup pairing and deployment controls', () => {
  it('defaults to paused local validation with no network and no credentials in output', async () => {
    const send = transport()
    expect(local.paused).toBe(true)
    expect(await manageTelegramPickup([], env, send)).toEqual({
      checked: 'local only', mode: 'staging', binding: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(send).not.toHaveBeenCalled()
  })
  it.each([
    { TELEGRAM_PICKUP_ENABLE_HOSTED: undefined }, { TELEGRAM_PICKUP_ENABLE_HOSTED: 'false' },
    { NEXT_PHASE: 'phase-production-build' }, { TELEGRAM_PICKUP_VERCEL_GIT_REF: undefined },
    { VERCEL_GIT_COMMIT_REF: undefined }, { VERCEL_GIT_COMMIT_REF: 'feature/unapproved' },
    { TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME: 'synthetic_rehearsal_bot' },
    { BOT_PICKUP_PILOT: 'true' }, { TELEGRAM_PICKUP_MODE: '' }, { TELEGRAM_PICKUP_ACCESS: 'public' },
    { TELEGRAM_ALLOWED_USER_IDS: '' }, { VERCEL_ENV: 'production' }, { TELEGRAM_PICKUP_DB_ORIGIN: 'https://other.invalid' },
    { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture' }, { STRIPE_SECRET_KEY: 'sk_live_fixture' },
    { TELEGRAM_PICKUP_WORKER_SECRET: env.TELEGRAM_WEBHOOK_SECRET }, { TELEGRAM_PICKUP_INSTRUCTIONS: '' },
    { TELEGRAM_PICKUP_BOT_USERNAME: undefined }, { TELEGRAM_PICKUP_BOT_ID: '501122' }, { STRIPE_ENABLED: 'false' }, { HUBBOPOS_ENABLED: 'true' }, { GRABFOOD_ENABLED: 'true' },
  ])('refuses incomplete or mixed staging configuration %#', overrides => {
    expect(hostedTelegramProfile({ ...env, ...overrides })).toBeNull()
  })
  it('binds the same identity across pause changes, but never a production profile to the sandbox', () => {
    expect(hostedTelegramProfile({ ...env, TELEGRAM_PICKUP_PAUSED: 'false' }).binding).toBe(local.binding)
    const live = { ...env, VERCEL_ENV: 'production', TELEGRAM_PICKUP_MODE: 'production',
      VERCEL_GIT_COMMIT_REF: 'release-fixture', TELEGRAM_PICKUP_VERCEL_GIT_REF: 'release-fixture',
      NEXT_PUBLIC_URL: 'https://www.madkrapow.com', TELEGRAM_PICKUP_APP_ORIGIN: 'https://www.madkrapow.com',
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture', STRIPE_SECRET_KEY: 'sk_live_fixture',
      TELEGRAM_PICKUP_BOT_ID: '707707', TELEGRAM_BOT_TOKEN: '707707:' + 'b'.repeat(30),
      TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID: 'acct_SeparateAccount',
      NEXT_PUBLIC_SUPABASE_URL: 'https://live-db.invalid', TELEGRAM_PICKUP_DB_ORIGIN: 'https://live-db.invalid' }
    expect(hostedTelegramProfile(live)).toMatchObject({ livemode: true, paused: true })
    expect(hostedTelegramProfile(live).binding).not.toEqual(local.binding)
    expect(hostedTelegramProfile({ ...live, TELEGRAM_PICKUP_BOT_USERNAME: 'synthetic_staging_bot' })).toBeNull()
    expect(hostedTelegramProfile({ ...live, TELEGRAM_PICKUP_ENABLE_HOSTED: undefined })).toBeNull()
    expect(hostedTelegramProfile({ ...live, NEXT_PHASE: 'phase-production-build' })).toBeNull()
    expect(hostedTelegramProfile({ ...live, NEXT_PUBLIC_URL: env.NEXT_PUBLIC_URL,
      TELEGRAM_PICKUP_APP_ORIGIN: env.NEXT_PUBLIC_URL })).toBeNull()
  })
  it.each([{ account: 'acct_OtherAccount' }, { username: 'other_bot' }, { paused: false }, { webhook: 'https://other.invalid' }])(
    'never replaces an unrelated destination, unpaused deployment or wrong identity %#', async mismatch => {
      const send = transport(mismatch)
      await expect(manageTelegramPickup(['--register=staging'], env, send)).rejects.toThrow()
      expect(writes(send)).toBe(0)
    })
  it('does not register without exact environment, pause, and invite-only selection', async () => {
    const send = transport()
    await expect(manageTelegramPickup(['--register=production'], env, send)).rejects.toThrow()
    await expect(manageTelegramPickup(['--register=staging'], { ...env, TELEGRAM_PICKUP_PAUSED: 'false' }, send)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
  it('registers only the two permitted updates, retains pending work, and verifies the result', async () => {
    const send = transport()
    expect(await manageTelegramPickup(['--register=staging'], env, send)).toMatchObject({ pendingUpdates: 0 })
    expect(writes(send)).toBe(1)
    await manageTelegramPickup(['--verify=staging'], env, send)
    expect(writes(send)).toBe(1)
    await expect(manageTelegramPickup(['--register=staging'], env, transport({ noSave: true }))).rejects.toThrow()
  })
})

import { runWorkers } from './run-telegram-pickup-workers.mjs'
it('runs all workers without provider keys and fails visibly on partial failure or a 200 with alerts', async () => {
  const limited = Object.fromEntries(['TELEGRAM_PICKUP_MODE', 'TELEGRAM_PICKUP_WORKER_SECRET',
    'TELEGRAM_PICKUP_APP_ORIGIN', 'NEXT_PUBLIC_URL'].map(k => [k, env[k]]))
  const send = vi.fn(async (u, init) => {
    expect(init.redirect).toBe('error')
    expect(init.method).toBe('POST')
    expect(init.headers.authorization).toBe('Bearer ' + env.TELEGRAM_PICKUP_WORKER_SECRET)
    if (u.endsWith('/health')) return Response.json({ ok: true, mode: 'staging' })
    if (u.endsWith('/notify')) return Response.json({ failed: 0, claimed: 1 })
    return Response.json({ ok: false, alerts: [{ reason: 'payment-needs-review' }] })
  })
  await expect(runWorkers(['--run=production'], limited, send)).rejects.toThrow()
  await expect(runWorkers(['--run=staging'], { ...limited, NEXT_PUBLIC_URL: 'https://other.invalid' }, send)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  expect(await runWorkers(['--run=staging'], limited, send)).toEqual({
    ok: false, reconcile: false, notify: true, health: true,
  })
  expect(send).toHaveBeenCalledTimes(3)
  send.mockRejectedValueOnce(Error('simulated outage'))
  expect((await runWorkers(['--run=staging'], limited, send)).ok).toBe(false)
  expect(send).toHaveBeenCalledTimes(6)
})

import { telegramRuntimeProfile, privateTelegramControl } from '../apps/web/src/lib/bots/telegram-profile.ts'
const mac = {
  ...env, NODE_ENV:'development', VERCEL_ENV:undefined,
  TELEGRAM_PICKUP_BOT_USERNAME:'synthetic_rehearsal_bot', TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME:'synthetic_rehearsal_bot',
  TELEGRAM_PICKUP_ENABLE_HOSTED:undefined, TELEGRAM_PICKUP_VERCEL_GIT_REF:undefined, VERCEL_GIT_COMMIT_REF:undefined,
  TELEGRAM_PICKUP_MAC_STAGING:'true', TELEGRAM_PICKUP_LOCAL_ORIGIN:'http://127.0.0.1:55330',
  NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:55321', TELEGRAM_PICKUP_DB_ORIGIN:'http://127.0.0.1:55321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY:'fixture_local', STRIPE_ENABLED:'true',
  LALAMOVE_ENABLED:'false',BILLPLZ_ENABLED:'false',GRABFOOD_ENABLED:'false',HUBBOPOS_ENABLED:'false',
}
describe('Explicit one-station Mac rehearsal',()=>{
  it('retains the original hosted checks and never treats Mac setup as a hosted installation',async()=>{
    expect(hostedTelegramProfile(mac)).toBeNull()
    expect(telegramRuntimeProfile(env)).toEqual(local)
    const d=telegramRuntimeProfile(mac)
    expect(d).toMatchObject({mode:'staging',paused:true,livemode:false,access:'invite',control:mac.TELEGRAM_PICKUP_LOCAL_ORIGIN})
    expect(d.binding).not.toEqual(local.binding)
    expect(telegramRuntimeProfile({...mac,TELEGRAM_PICKUP_PAUSED:'false'}).binding).toEqual(d.binding)
    const simulated = transport({username:mac.TELEGRAM_PICKUP_BOT_USERNAME})
    const send = vi.fn(async(u,init)=>{
      if(u.endsWith('/health')){
        expect(u).toBe('http://127.0.0.1:55330/api/cron/telegram-pickup/health')
        return Response.json({ok:true,mode:d.mode,binding:d.binding,access:d.access,paused:true,newOrdersEnabled:false})
      }
      if(init.headers?.Authorization)expect(u).toBe('https://api.stripe.com/v1/account')
      return simulated(u,init)
    })
    const result = await manageTelegramPickup(['--register=staging'],mac,send)
    expect(result).toMatchObject({checked:'registered and verified',mode:'staging'})
    expect(writes(simulated)).toBe(1)
    expect(send.mock.calls.every(([u])=>!u.startsWith(mac.TELEGRAM_PICKUP_APP_ORIGIN))).toBe(true)
  })
  it.each([
    {VERCEL_ENV:'preview'}, {VERCEL:'1'}, {NODE_ENV:'production'}, {TELEGRAM_PICKUP_MODE:'production'},
    {TELEGRAM_PICKUP_ACCESS:'public'}, {BOT_PICKUP_PILOT:'true'}, {TELEGRAM_PICKUP_MAC_STAGING:undefined},
    {TELEGRAM_PICKUP_LOCAL_ORIGIN:undefined}, {TELEGRAM_PICKUP_LOCAL_ORIGIN:'http://127.0.0.1:55321'},
    {TELEGRAM_PICKUP_DB_ORIGIN:'http://127.0.0.1:55331'}, {NEXT_PUBLIC_SUPABASE_URL:'https://db.invalid'},
    {TELEGRAM_PICKUP_APP_ORIGIN:'https://www.madkrapow.com',NEXT_PUBLIC_URL:'https://www.madkrapow.com'},
    {TELEGRAM_PICKUP_APP_ORIGIN:'http://stage.invalid',NEXT_PUBLIC_URL:'http://stage.invalid'},
    {TELEGRAM_PICKUP_KITCHEN_CHAT_ID:'-888'}, {TELEGRAM_PICKUP_BOT_USERNAME:'other_bot'},
    {TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME:undefined}, {TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME:'other_bot'},
    {TELEGRAM_PICKUP_ENABLE_HOSTED:'true'},
    {STRIPE_SECRET_KEY:'sk_live_fixture'}, {NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:'pk_live_fixture'},
    {TELEGRAM_ALLOWED_USER_IDS:''}, {TELEGRAM_PICKUP_WORKER_SECRET:mac.TELEGRAM_WEBHOOK_SECRET},
    {TELEGRAM_CATALOGUE_IMAGE_BASE_URL:'https://cdn.invalid/public/'}, {LALAMOVE_ENABLED:'true'},
    {GRABFOOD_ENABLED:'true'}, {HUBBOPOS_ENABLED:'true'}, {RESEND_API_KEY:'not-used'},
  ])('rejects mismatched or non-isolated profile before provider contact %#',async change=>{
    const mocked=vi.fn()
    expect(telegramRuntimeProfile({...mac,...change})).toBeNull()
    await expect(manageTelegramPickup(['--register=staging'],{...mac,...change},mocked)).rejects.toThrow()
    expect(mocked).not.toHaveBeenCalled()
  })
  it('keeps all worker traffic off the ingress and refuses a partial local setup',async()=>{
    const minimal=Object.fromEntries(['TELEGRAM_PICKUP_MODE','TELEGRAM_PICKUP_MAC_STAGING',
      'TELEGRAM_PICKUP_LOCAL_ORIGIN','TELEGRAM_PICKUP_APP_ORIGIN','TELEGRAM_PICKUP_WORKER_SECRET','NODE_ENV','NEXT_PUBLIC_URL']
      .map(k=>[k,mac[k]]))
    const send=vi.fn(async(u,init)=>{
      expect(init.redirect).toBe('error')
      expect(u.startsWith(mac.TELEGRAM_PICKUP_LOCAL_ORIGIN+'/api/cron/telegram-pickup/')).toBe(true)
      return Response.json({ok:true,mode:'staging',alerts:[],failed:0,claimed:0})
    })
    expect(privateTelegramControl(minimal)).toBe(mac.TELEGRAM_PICKUP_LOCAL_ORIGIN)
    expect((await runWorkers(['--run=staging'],minimal,send)).ok).toBe(true)
    await expect(runWorkers(['--run=staging'],{...minimal,TELEGRAM_PICKUP_LOCAL_ORIGIN:undefined},send)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(3)
  })
})
