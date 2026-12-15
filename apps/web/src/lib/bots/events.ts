import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import type { BotPlatform } from './conversation'
import { telegramDeployment } from './telegram-deployment'

const activeEvent = new AsyncLocalStorage<string>()

// The DB notes a mutation in the same transaction as the session write.
// A webhook retried after a lost outbound reply can redraw instead of reapplying.
export function eventStamp() {
  const token = activeEvent.getStore()
  return token ? { last_event_token: token } : {}
}

export async function processBotEvent(
  platform: BotPlatform,
  platformUserId: string,
  eventId: string,
  handle: (recover: boolean) => Promise<void>,
): Promise<void> {
  if (platform !== 'telegram' || !telegramDeployment()) throw new Error('Telegram pickup unavailable')
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key || !eventId || !platformUserId) throw new Error('Missing bot event configuration')
  const db = createServerClient(url, key, { cookies: { getAll: () => [], setAll: () => {} } })
  const token = randomUUID()
  const { data: claim, error } = await db.rpc('claim_bot_event', {
    p_platform: platform, p_user_id: platformUserId, p_event_id: eventId, p_token: token,
  })
  if (error || !['done', 'start', 'recover'].includes(claim)) throw new Error('Bot event temporarily unavailable')
  if (claim === 'done') return
  try {
    await activeEvent.run(token, () => handle(claim === 'recover'))
  } catch (cause) {
    // A crash before release is recoverable when the lease expires.
    await db.rpc('finish_bot_event', { p_token: token, p_success: false })
    throw cause
  }
  const result = await db.rpc('finish_bot_event', { p_token: token, p_success: true })
  if (result.error || result.data !== true) throw new Error('Bot event acknowledgement unavailable')
}
