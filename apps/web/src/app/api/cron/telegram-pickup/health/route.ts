import { authorizeTelegramWorker, telegramCanStart, telegramDeployment, telegramRuntimeReady, telegramService } from '@/lib/bots/telegram-deployment'
import { getFreshBotSettings, getOperatingHoursForBot } from '@/lib/bots/settings'
export const runtime = 'nodejs'

export async function POST(req: Request) {
  if (!authorizeTelegramWorker(req)) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const d = telegramDeployment()
    if (!d || !await telegramRuntimeReady()) throw Error('No hosted binding')
    const settings = await getFreshBotSettings()
    const { data, error } = await telegramService().rpc('telegram_pickup_health', { p_binding: d.binding })
    if (error || !settings || !data) throw Error('Worker not ready')
    const ok = ['failed_notices', 'overdue_notices', 'payment_issues', 'stale_pending'].every(k => data[k] === 0)
    return Response.json({ ok, mode: d.mode, binding: d.binding, access: d.access, paused: d.paused,
      newOrdersEnabled: telegramCanStart(settings),
      open: Boolean(settings.operating_hours) && getOperatingHoursForBot(settings).isOpen, ...data },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } })
  } catch {
    return Response.json({ ok: false }, { status: 503 })
  }
}
