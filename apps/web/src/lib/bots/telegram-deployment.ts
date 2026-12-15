import { timingSafeEqual } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import { getStripeConfigResult } from '@/lib/stripe/config'
import type { BotSettings } from './settings'
import { telegramRuntimeProfile } from './telegram-profile'

export function telegramDeployment() {
  const deployment = telegramRuntimeProfile(process.env)
  const stripe = getStripeConfigResult()
  if (!deployment || !stripe.available || stripe.mode !== (deployment.livemode ? 'live' : 'test')) return null
  return deployment
}

export function telegramPickupBinding() {
  return telegramDeployment()?.binding ?? null
}

export function telegramUserAllowed(id: string | number) {
  const d = telegramDeployment()
  if (!d || !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) return false
  if (d.mode === 'production' && d.access === 'public') return true
  const ids = process.env.TELEGRAM_ALLOWED_USER_IDS?.trim()
  return Boolean(ids && /^\d+(?:\s*,\s*\d+)*$/.test(ids) && ids.split(',').some(k => k.trim() === String(id)))
}

export function telegramCanStart(settings: BotSettings | null) {
  const d = telegramDeployment()
  if (!d || d.paused || !settings?.telegram_bot_enabled || settings.pickup_enabled === false) return false
  // A hosted operation must explicitly confirm pickup and operating hours.
  return settings.pickup_enabled === true && Boolean(settings.operating_hours)
}

export function telegramService() {
  const d = telegramDeployment()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!d || !key) throw Error('No hosted Telegram installation')
  return createServerClient(d.database, key, { cookies: { getAll: () => [], setAll: () => {} } })
}

// A valid environment is not enough: a fresh database deliberately has no
// approved binding. This also rejects an unpaired DB before creating a chat.
export async function telegramRuntimeReady(): Promise<boolean> {
  const d = telegramDeployment()
  if (!d) return false
  try {
    const { data, error } = await telegramService().from('telegram_pickup_installation')
      .select('mode,binding').eq('slot', 1).single()
    return !error && data?.mode === d.mode && data?.binding === d.binding
  } catch { return false }
}

export function authorizeTelegramWorker(req: Request): boolean {
  const expected = process.env.TELEGRAM_PICKUP_WORKER_SECRET
  if (!expected || !/^[\w-]{32,256}$/.test(expected)) return false
  const header = Buffer.from(req.headers.get('authorization') ?? '')
  const auth = Buffer.from('Bearer ' + expected)
  return header.length === auth.length && timingSafeEqual(header, auth)
}
