import { telegramApiUrl } from './telegram'
import { telegramClip, pickupEstimate } from './telegram-ux'
import { telegramDeployment, telegramRuntimeReady, telegramService, telegramUserAllowed } from './telegram-deployment'

interface Notice {
  stage: 'preparing' | 'ready' | 'collected' | 'cancelled'
  audience: 'customer' | 'kitchen'
  target: string
  code: string
  total: number
  minutes: number | null
  items: Array<{ name: string; quantity: number; options: string[] | null }> | null
}

type Attempt = { outcome: 'sent' | 'rejected' | 'recipient_mismatch' | 'retry'; wait?: number }

function formatNotice(n: Notice, instructions: string): string | null {
  const label = '#' + n.code
  if (n.audience === 'kitchen') {
    if (n.stage !== 'preparing' || !n.items?.length ||
      n.target !== process.env.TELEGRAM_PICKUP_KITCHEN_CHAT_ID?.trim() || !/^-\d+$/.test(n.target)) return null
    const items = n.items.map(item => item.quantity + ' × ' + item.name +
      (item.options?.length ? ' (' + item.options.join(', ') + ')' : ''))
    // This is an alert, not a substitute for a complete kitchen ticket.
    return telegramClip(['Paid Telegram pickup ' + label + ' · RM' + (n.total / 100).toFixed(2),
      'Use the merchant order for all details.', ...items].join('\n'), 3900)
  }
  if (n.audience !== 'customer' || !telegramUserAllowed(n.target)) return null
  switch (n.stage) {
    case 'preparing':
      return ['Payment received. We’re preparing your pickup order ' + label + '.',
        pickupEstimate(n.minutes), 'Wait for the Ready message before collecting.'].filter(Boolean).join('\n')
    case 'ready':
      return ['Ready for pickup! Show ' + label + ' at the counter.', instructions].join('\n')
    case 'collected': return 'Order ' + label + ' collected. Enjoy your meal!'
    case 'cancelled': return 'Pickup order ' + label + ' was cancelled. Check /status before ordering again.'
    default: return null
  }
}

// Telegram sendMessage has no idempotency key. A transport failure after
// acceptance can duplicate an alert, but never an order, payment or print.
async function deliver(n: Notice, instructions: string): Promise<Attempt> {
  const text = formatNotice(n, instructions)
  if (!text) return { outcome: 'recipient_mismatch' }
  try {
    const response = await fetch(telegramApiUrl('sendMessage'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ chat_id: n.target, text, disable_web_page_preview: true }),
    })
    const body = await response.json().catch(() => null)
    if (response.ok && body?.ok === true && Number.isSafeInteger(body?.result?.message_id)) return { outcome: 'sent' }
    const code = Number.isInteger(body?.error_code) ? body.error_code : response.status
    if (code === 429) {
      const wait = body?.parameters?.retry_after
      return { outcome: 'retry', wait: Number.isSafeInteger(wait) && wait > 0 ? Math.min(wait, 86400) : 60 }
    }
    if (code >= 400 && code < 500 && code !== 408) return { outcome: 'rejected' }
    return { outcome: 'retry' }
  } catch {
    // Do not log the request, URL, recipient, token or provider body.
    return { outcome: 'retry' }
  }
}

export async function drainTelegramNotices() {
  const d = telegramDeployment()
  if (!d || !await telegramRuntimeReady()) throw Error('Telegram worker unavailable')
  const db = telegramService()
  const args = { p_binding: d.binding }
  const { data, error } = await db.rpc('claim_telegram_pickup_notifications', { ...args, p_limit: 4 })
  if (error || !Array.isArray(data)) throw Error('Telegram queue unavailable')
  const tally = { claimed: data.length, sent: 0, deferred: 0, failed: 0, superseded: 0 }
  await Promise.all(data.map(async job => {
    const key = { ...args, p_id: job.id, p_token: job.claim_token }
    const fresh = await db.rpc('telegram_pickup_notification_payload', key)
    if (fresh.error) throw Error('Telegram payload unavailable')
    const result: Attempt = fresh.data ? await deliver(fresh.data, d.instructions) : { outcome: 'recipient_mismatch' }
    const ack = await db.rpc('finish_telegram_pickup_notification', {
      ...key, p_outcome: result.outcome, p_wait_seconds: result.wait ?? 0,
    })
    if (ack.error) throw Error('Telegram acknowledgement unavailable')
    if (ack.data !== true) tally.superseded++
    else if (result.outcome === 'sent') tally.sent++
    else if (result.outcome === 'retry' && job.attempt < 6) tally.deferred++
    else tally.failed++
  }))
  return tally
}
