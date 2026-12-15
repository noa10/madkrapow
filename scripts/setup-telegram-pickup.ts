// Node 24+, operator workstation only. No .env auto-loader and NO network by
// default. Never print tokens, Telegram URLs, response bodies or fetch errors.
import { pathToFileURL } from 'node:url'
import { telegramRuntimeProfile } from '../apps/web/src/lib/bots/telegram-profile.ts'

export async function manageTelegramPickup(
  args: string[], env: NodeJS.ProcessEnv, send: typeof fetch = fetch,
) {
  const d = telegramRuntimeProfile(env)
  if (!d) throw Error('Invalid hosted configuration')
  const action = args.length === 0 ? '--check' : args[0]
  if (args.length > 1 || !['--check', '--verify=' + d.mode, '--register=' + d.mode].includes(action)) {
    throw Error('Specify the exact environment')
  }
  if (action === '--check') return { checked: 'local only', mode: d.mode, binding: d.binding }
  const register = action.startsWith('--register=')
  if (register && (!d.paused || d.access !== 'invite')) throw Error('Pause and restrict orders first')
  const expected = env.TELEGRAM_PICKUP_BOT_USERNAME?.toLowerCase()
  if (!expected) throw Error('Missing bot identity')
  const json = async (url: string, options: RequestInit) => {
    const response = await send(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'error' })
    if (!response.ok) throw Error('Upstream unavailable')
    return response.json()
  }
  const tg = async (method: string, body: Record<string, unknown> = {}) => {
    const result = await json('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN?.trim() + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    if (result?.ok !== true) throw Error('Telegram unavailable')
    return result.result
  }
  const identity = await tg('getMe')
  if (!identity?.is_bot || String(identity.id) !== d.bot || identity.username?.toLowerCase() !== expected) {
    throw Error('Wrong bot')
  }
  const account = await json('https://api.stripe.com/v1/account', {
    method: 'GET', headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY },
  })
  if (account?.id !== d.account) throw Error('Wrong Stripe account')
  const health = await json(('control' in d ? d.control : d.origin) + '/api/cron/telegram-pickup/health', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.TELEGRAM_PICKUP_WORKER_SECRET },
  })
  if (health?.ok !== true || health.mode !== d.mode || health.binding !== d.binding ||
      health.access !== d.access || health.paused !== d.paused ||
      (register && health.newOrdersEnabled !== false)) throw Error('Deployment not ready')
  const url = d.origin + '/api/bots/telegram/webhook'
  let info = await tg('getWebhookInfo')
  if (typeof info?.url !== 'string' || (info.url !== '' && info.url !== url)) throw Error('Webhook conflict')
  if (register) {
    // No chat messages; never discard an update or replace another destination.
    if (await tg('setWebhook', {
      url, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    }) !== true) throw Error('Registration failed')
    info = await tg('getWebhookInfo')
  }
  if (info?.url !== url || !Array.isArray(info.allowed_updates) ||
      [...info.allowed_updates].sort().join(',') !== 'callback_query,message') throw Error('Verify webhook settings')
  return { checked: register ? 'registered and verified' : 'registered settings', mode: d.mode,
    pendingUpdates: Number.isSafeInteger(info.pending_update_count) ? info.pending_update_count : null }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  manageTelegramPickup(process.argv.slice(2), process.env).then(result => console.log(JSON.stringify(result)))
    .catch(() => {
      console.error('Telegram pickup check failed. Verify secrets, mode, bot, account, installation, pause and callback settings. No automatic retry.')
      process.exitCode = 1
    })
}
