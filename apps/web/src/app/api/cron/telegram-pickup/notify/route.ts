import { authorizeTelegramWorker } from '@/lib/bots/telegram-deployment'
import { drainTelegramNotices } from '@/lib/bots/telegram-outbox'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  if (!authorizeTelegramWorker(req)) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const result = await drainTelegramNotices()
    if (result.failed) console.error('[Telegram pickup] Notification requires staff review', result.failed)
    return Response.json(result, { status: result.failed ? 503 : 200 })
  } catch {
    return Response.json({ error: 'Telegram notification queue unavailable' }, { status: 503 })
  }
}
