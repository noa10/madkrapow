// External scheduler, Node 24+. This intentionally has no bot, Stripe or DB
// credentials. Run once per tick; overlapping invocations are lease-protected.
import { pathToFileURL } from 'node:url'
import { privateStagingRequested, privateTelegramControl } from '../apps/web/src/lib/bots/telegram-profile.ts'

export async function runWorkers(args, env, send = fetch) {
  const mode = env.TELEGRAM_PICKUP_MODE
  const secret = env.TELEGRAM_PICKUP_WORKER_SECRET
  if (!['staging','production'].includes(mode) || args.length !== 1 || args[0] !== '--run=' + mode ||
      !/^[\w-]{32,256}$/.test(secret || '')) throw Error('Invalid schedule configuration')
  const app = new URL(env.TELEGRAM_PICKUP_APP_ORIGIN)
  if (app.protocol !== 'https:' || app.origin !== env.TELEGRAM_PICKUP_APP_ORIGIN ||
      app.origin !== env.NEXT_PUBLIC_URL || app.port || app.hostname.endsWith('.') ||
      /^(www\.)?madkrapow\.com$/.test(app.hostname) !== (mode === 'production')) {
    throw Error('Invalid deployment')
  }
  const privateMode = privateStagingRequested(env)
  const control = privateMode ? privateTelegramControl(env) : app.origin
  if (!control || (!privateMode && /(?:^|\.)trycloudflare\.com$/.test(app.hostname))) throw Error('Invalid worker origin')
  async function call(name) {
    try {
      const response = await send(control + '/api/cron/telegram-pickup/' + name, {
        method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + secret },
        signal: AbortSignal.timeout(name === 'reconcile' ? 45000 : 10000),
      })
      if (!response.ok) return false
      const result = await response.json()
      if (name === 'notify') return result?.failed === 0 && Number.isSafeInteger(result?.claimed)
      if (name === 'reconcile') return result?.ok === true && Array.isArray(result.alerts) && result.alerts.length === 0
      return result?.ok === true && result.mode === mode
    } catch { return false }
  }
  // Give each queue a chance even if the other worker is unavailable.
  const [reconcile, notify] = await Promise.all([call('reconcile'), call('notify')])
  const health = await call('health')
  return { ok: reconcile && notify && health, reconcile, notify, health }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runWorkers(process.argv.slice(2), process.env).then(result => {
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  }).catch(() => {
    console.error('Telegram worker tick refused. Check environment and deployment.')
    process.exitCode = 1
  })
}
