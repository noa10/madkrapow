import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manageTelegramCommands } from './setup-telegram-commands.ts'
import { hostedTelegramProfile } from '../apps/web/src/lib/bots/telegram-profile.ts'
import { TELEGRAM_PICKUP_COMMANDS } from '../apps/web/src/lib/bots/telegram-commands.ts'

const fixture = {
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
const profile = hostedTelegramProfile(fixture)
const register = ['--register=staging', '--chat=901090']
function withBackup(t, args = register) {
  return mkdtemp(join(tmpdir(), 'mk-commands-')).then(dir => {
    t.after(() => rm(dir, { recursive: true, force: true }))
    return [...args, '--backup=' + join(dir, 'prior.json')]
  })
}
const verify = ['--verify=staging', '--chat=901090']

function mockTransport({ commands = [], menu = { type: 'default' }, wrongIdentity = false,
  wrongWebhook = false, wrongChat = false, ignoreWrite = false } = {}) {
  const writes = []
  let calls = 0
  const send = async (url, init) => {
    calls++
    assert.equal(init.redirect, 'error')
    const method = url.split('/').at(-1)
    const payload = init.body ? JSON.parse(init.body) : null
    const tg = result => Response.json({ ok: true, result })
    switch (method) {
      case 'getMe': return tg({ id: wrongIdentity ? 303303 : 505505, is_bot: true, username: 'fictitious_bot' })
      case 'getWebhookInfo': return tg({ url: wrongWebhook ? 'https://other.invalid' : fixture.NEXT_PUBLIC_URL + '/api/bots/telegram/webhook',
        allowed_updates: ['message', 'callback_query'], pending_update_count: 0 })
      case 'account': return Response.json({ id: profile.account })
      case 'health': return Response.json({ ok: true, mode: 'staging', binding: profile.binding, paused: true,
        access: 'invite', newOrdersEnabled: false })
      case 'getChat':
        assert.equal(payload.chat_id, 901090)
        return tg({ id: wrongChat ? 900900 : 901090, type: 'private' })
      case 'getMyCommands':
      case 'deleteMyCommands':
      case 'setMyCommands': {
        assert.deepEqual(payload.scope, { type: 'chat', chat_id: 901090 })
        assert.equal(payload.language_code, '')
        if (method === 'getMyCommands') return tg(commands)
        writes.push(method)
        if (!ignoreWrite) commands = method === 'deleteMyCommands' ? [] : payload.commands
        return tg(true)
      }
      case 'getChatMenuButton':
      case 'setChatMenuButton': {
        assert.equal(payload.chat_id, 901090)
        if (method === 'getChatMenuButton') return tg(menu)
        writes.push(method)
        if (!ignoreWrite) menu = payload.menu_button
        return tg(true)
      }
      default: throw Error('Unexpected method')
    }
  }
  return { send, writes, count: () => calls }
}

test('check does not call any provider or output secret data', async () => {
  const fixed = mockTransport()
  const result = await manageTelegramCommands([], fixture, fixed.send)
  assert.equal(fixed.count(), 0)
  assert.deepEqual(result.commands.map(({command}) => command), ['menu', 'cart', 'status', 'help'])
  assert.ok(!JSON.stringify(result).includes(fixture.TELEGRAM_BOT_TOKEN))
})

test('registration is an explicit request for an approved tester while paused, staging only', async t => {
  const fixed = mockTransport()
  const args = await withBackup(t)
  await assert.rejects(manageTelegramCommands(register, fixture, fixed.send))
  await assert.rejects(manageTelegramCommands([args[0], '--chat=901091', args[2]], fixture, fixed.send))
  await assert.rejects(manageTelegramCommands(args, { ...fixture, TELEGRAM_PICKUP_PAUSED: 'false' }, fixed.send))
  await assert.rejects(manageTelegramCommands(args, { ...fixture, TELEGRAM_PICKUP_MODE: 'production' }, fixed.send))
  await assert.rejects(manageTelegramCommands(['--register=production', args[1], args[2]], fixture, fixed.send))
  assert.equal(fixed.count(), 0)
})

test('wrong registration, identity, or existing custom settings are never overwritten', async t => {
  const args = await withBackup(t)
  for (const options of [{ wrongIdentity: true }, { wrongWebhook: true }, { wrongChat: true },
    { commands: [{ command: 'old', description: 'Old menu' }] }, { menu: { type: 'web_app', text: 'Old app' } }]) {
    const fixed = mockTransport(options)
    await assert.rejects(manageTelegramCommands(args, fixture, fixed.send))
    assert.deepEqual(fixed.writes, [])
  }
})

test('verify reads; register and restore act on one private tester; repeat is idempotent', async t => {
  const args = await withBackup(t)
  const fixed = mockTransport()
  await assert.rejects(manageTelegramCommands(verify, fixture, fixed.send))
  assert.deepEqual(fixed.writes, [])
  assert.deepEqual((await manageTelegramCommands(args, fixture, fixed.send)).commands, TELEGRAM_PICKUP_COMMANDS)
  assert.equal((await manageTelegramCommands(verify, fixture, fixed.send)).checked, 'registered settings')
  assert.equal((await manageTelegramCommands(await withBackup(t), fixture, fixed.send)).checked, 'registered and verified')
  assert.deepEqual(fixed.writes, ['setMyCommands', 'setChatMenuButton'])
  const backup = await readFile(args[2].slice('--backup='.length), 'utf8')
  assert.ok(!backup.includes(fixture.TELEGRAM_BOT_TOKEN))
  await assert.rejects(manageTelegramCommands(args, fixture, fixed.send)) // never overwrite the original snapshot.
  const restore = ['--restore=staging', args[1], args[2]]
  assert.equal((await manageTelegramCommands(restore, fixture, fixed.send)).checked, 'restored and verified')
  await manageTelegramCommands(restore, fixture, fixed.send)
  assert.deepEqual(fixed.writes, ['setMyCommands', 'setChatMenuButton', 'deleteMyCommands', 'setChatMenuButton'])
  await assert.rejects(manageTelegramCommands(verify, fixture, fixed.send))
  const rejected = mockTransport({ ignoreWrite: true })
  await assert.rejects(manageTelegramCommands(await withBackup(t), fixture, rejected.send))
})
