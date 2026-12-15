import { createHash } from 'node:crypto'

/** Shared by the hosted server and the read-only-by-default registration tool.
 * No external calls, no deployment URL derived from an incoming request. */
export function hostedTelegramProfile(c: NodeJS.ProcessEnv) {
  const mode = c.TELEGRAM_PICKUP_MODE
  if (mode !== 'staging' && mode !== 'production') return null
  // The opt-in must be set on the protected release ref, not on all previews.
  // A build does not run this integration, even with the runtime variables.
  if (c.TELEGRAM_PICKUP_ENABLE_HOSTED !== 'true' || c.NEXT_PHASE === 'phase-production-build' ||
      !c.TELEGRAM_PICKUP_VERCEL_GIT_REF || c.TELEGRAM_PICKUP_VERCEL_GIT_REF !== c.VERCEL_GIT_COMMIT_REF ||
      privateStagingRequested(c)) return null
  const livemode = mode === 'production'
  if (c.BOT_PICKUP_PILOT === 'true' || c.VERCEL_ENV !== (livemode ? 'production' : 'preview')) return null
  if (!livemode && (c.HUBBOPOS_ENABLED === 'true' || c.GRABFOOD_ENABLED === 'true')) return null
  const access = c.TELEGRAM_PICKUP_ACCESS
  if (access !== 'invite' && !(livemode && access === 'public')) return null
  if (access === 'invite' && !/^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(c.TELEGRAM_ALLOWED_USER_IDS?.trim() ?? '')) return null
  const username = c.TELEGRAM_PICKUP_BOT_USERNAME?.toLowerCase()
  if (!username || !/^[a-z0-9_]{2,29}bot$/.test(username) ||
      (livemode && /(?:^|_)(?:staging|sandbox|test)(?:_|bot$)/.test(username))) return null
  const bot = c.TELEGRAM_PICKUP_BOT_ID
  const account = c.TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID
  const token = c.TELEGRAM_BOT_TOKEN?.trim()
  if (!bot || !/^[1-9]\d{4,19}$/.test(bot) || !token || !/^\d+:[\w-]{24,}$/.test(token) ||
      token.split(':')[0] !== bot || !account || !/^acct_[A-Za-z0-9]{8,}$/.test(account)) return null
  if (!/^[\w-]{32,256}$/.test(c.TELEGRAM_WEBHOOK_SECRET ?? '') ||
      !/^[\w-]{32,256}$/.test(c.TELEGRAM_PICKUP_WORKER_SECRET ?? '') ||
      c.TELEGRAM_PICKUP_WORKER_SECRET === c.TELEGRAM_WEBHOOK_SECRET ||
      !c.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_') || !c.SUPABASE_SERVICE_ROLE_KEY ||
      (c.STRIPE_ENABLED !== undefined && c.STRIPE_ENABLED !== 'true') || !c.STRIPE_SECRET_KEY?.startsWith(livemode ? 'sk_live_' : 'sk_test_') ||
      !c.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith(livemode ? 'pk_live_' : 'pk_test_')) return null
  const instructions = c.TELEGRAM_PICKUP_INSTRUCTIONS?.trim()
  if (!instructions || instructions.length > 300 || /[\u0000-\u001F]/.test(instructions)) return null
  try {
    const app = new URL(c.NEXT_PUBLIC_URL ?? '')
    const db = new URL(c.NEXT_PUBLIC_SUPABASE_URL ?? '')
    for (const u of [app, db]) {
      if (u.protocol !== 'https:' || u.href !== u.origin + '/' || u.username || u.password || u.port ||
        ['localhost','127.0.0.1','[::1]'].includes(u.hostname) || u.hostname.endsWith('.')) return null
    }
    if (app.origin !== c.TELEGRAM_PICKUP_APP_ORIGIN || db.origin !== c.TELEGRAM_PICKUP_DB_ORIGIN ||
        app.origin === db.origin || /^(www\.)?madkrapow\.com$/.test(app.hostname) !== livemode) return null
    const binding = createHash('sha256').update(JSON.stringify(
      ['telegram-pickup-v1', mode, app.origin, db.origin, bot, account],
    )).digest('hex')
    return { mode, origin: app.origin, database: db.origin, account, bot, access, binding, livemode,
      instructions, paused: c.TELEGRAM_PICKUP_PAUSED !== 'false' } as const
  } catch { return null }
}

// The one private rehearsal topology. This is a separate opt-in mode, never
// a relaxation of hostedTelegramProfile, and never automatic on a local URL.
const localApp = 'http://127.0.0.1:55330'
const localDb = 'http://127.0.0.1:55321'

export function privateStagingRequested(c: NodeJS.ProcessEnv) {
  return c.TELEGRAM_PICKUP_MAC_STAGING !== undefined || c.TELEGRAM_PICKUP_LOCAL_ORIGIN !== undefined ||
    c.TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME !== undefined
}

// Minimal operator environment: do not require any provider or DB credential
// on the worker scheduler. An invalid local deployment MUST NOT fall through
// to sending the worker credential to the external tunnel hostname.
export function privateTelegramControl(c: NodeJS.ProcessEnv) {
  if (c.TELEGRAM_PICKUP_MAC_STAGING !== 'true' || c.TELEGRAM_PICKUP_MODE !== 'staging' ||
      !['development', 'test'].includes(c.NODE_ENV ?? '') || c.VERCEL_ENV !== undefined ||
      c.VERCEL !== undefined || c.VERCEL_URL !== undefined || c.TELEGRAM_PICKUP_LOCAL_ORIGIN !== localApp) return null
  try {
    const publicUrl = new URL(c.TELEGRAM_PICKUP_APP_ORIGIN ?? '')
    if (publicUrl.protocol !== 'https:' || publicUrl.origin !== c.TELEGRAM_PICKUP_APP_ORIGIN ||
        publicUrl.origin !== c.NEXT_PUBLIC_URL || publicUrl.port ||
        !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(publicUrl.hostname) ||
        /(?:^|\.)(?:madkrapow\.com|localhost|local|internal|lan)$/.test(publicUrl.hostname)) return null
    return localApp
  } catch { return null }
}

export function telegramRuntimeProfile(c: NodeJS.ProcessEnv) {
  if (!privateStagingRequested(c)) return hostedTelegramProfile(c)
  const control = privateTelegramControl(c)
  const username = c.TELEGRAM_PICKUP_BOT_USERNAME?.toLowerCase()
  const privateBot = c.TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME?.toLowerCase()
  if (!control || c.BOT_PICKUP_PILOT === 'true' || c.TELEGRAM_PICKUP_ENABLE_HOSTED === 'true' ||
      c.TELEGRAM_PICKUP_ACCESS !== 'invite' ||
      !privateBot || !/^[a-z0-9_]{2,29}bot$/.test(privateBot) || privateBot !== username ||
      c.NEXT_PUBLIC_SUPABASE_URL !== localDb || c.TELEGRAM_PICKUP_DB_ORIGIN !== localDb ||
      !c.NEXT_PUBLIC_SUPABASE_ANON_KEY || !c.SUPABASE_SERVICE_ROLE_KEY ||
      c.TELEGRAM_PICKUP_KITCHEN_CHAT_ID || c.TELEGRAM_PILOT_KITCHEN_CHAT_ID ||
      c.TELEGRAM_KITCHEN_GROUP_CHAT_ID || c.TELEGRAM_CATALOGUE_IMAGE_BASE_URL ||
      c.STRIPE_ENABLED !== 'true' || !c.STRIPE_SECRET_KEY?.startsWith('sk_test_') ||
      !c.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_') || !c.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_') ||
      ['LALAMOVE_ENABLED','BILLPLZ_ENABLED','GRABFOOD_ENABLED','HUBBOPOS_ENABLED'].some(key => c[key] !== 'false') ||
      ['LALAMOVE_API_KEY','LALAMOVE_API_SECRET','BILLPLZ_API_KEY','GRABFOOD_CLIENT_SECRET','HUBBOPOS_CLIENT_SECRET',
        'WHATSAPP_ACCESS_TOKEN','RESEND_API_KEY','BRIDGE_SECRET','NEXT_PUBLIC_PRINT_BRIDGE_TOKEN'].some(key => Boolean(c[key]))) return null

  const bot = c.TELEGRAM_PICKUP_BOT_ID
  const account = c.TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID
  const token = c.TELEGRAM_BOT_TOKEN?.trim()
  const ids = c.TELEGRAM_ALLOWED_USER_IDS?.trim()
  const instructions = c.TELEGRAM_PICKUP_INSTRUCTIONS?.trim()
  if (!bot || !/^[1-9]\d{4,19}$/.test(bot) || !token || !/^\d+:[\w-]{24,}$/.test(token) ||
      token.split(':')[0] !== bot || !account || !/^acct_[A-Za-z0-9]{8,}$/.test(account) ||
      !ids || !/^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(ids) ||
      ids.split(',').some(id => !Number.isSafeInteger(Number(id))) ||
      !/^[\w-]{32,256}$/.test(c.TELEGRAM_WEBHOOK_SECRET ?? '') ||
      !/^[\w-]{32,256}$/.test(c.TELEGRAM_PICKUP_WORKER_SECRET ?? '') ||
      c.TELEGRAM_PICKUP_WORKER_SECRET === c.TELEGRAM_WEBHOOK_SECRET ||
      !instructions || instructions.length > 300 || /[\u0000-\u001F]/.test(instructions)) return null

  const origin = c.TELEGRAM_PICKUP_APP_ORIGIN!
  const binding = createHash('sha256').update(JSON.stringify(
    ['telegram-private-staging-v1', origin, control, localDb, bot, account],
  )).digest('hex')
  return { mode: 'staging', origin, database: localDb, account, bot, access: 'invite', binding, livemode: false,
    instructions, paused: c.TELEGRAM_PICKUP_PAUSED !== 'false', control } as const
}
