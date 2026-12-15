import { NextResponse } from 'next/server'
import { authorizeTelegramWorker, telegramDeployment, telegramService } from '@/lib/bots/telegram-deployment'
import { runTelegramPickupReconciliation, TelegramReconciliationWarning } from '@/lib/bots/reconciliation'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request) {
  if (!authorizeTelegramWorker(req)) {
    return NextResponse.json({ ok: false }, { status: 401 })
  }
  const deploy = telegramDeployment()
  if (!deploy) {
    return NextResponse.json({ ok: false, reason: 'telegram-unavailable' }, { status: 503 })
  }
  try {
    const summary = await runTelegramPickupReconciliation(telegramService())
    if (summary.alerts.length) {
      // Outbound notifications are not sent by this worker. The caller can
      // page an operator on this restricted response or on this structured log.
      console.error('[Telegram pickup reconciliation] Operator review', summary.alerts)
    }
    return NextResponse.json({ ok: summary.alerts.length === 0, ...summary })
  } catch (error) {
    const reason = error instanceof TelegramReconciliationWarning ? error.reason : 'processor-unavailable'
    console.error('[Telegram pickup reconciliation] Batch failed', { reason })
    return NextResponse.json({ ok: false, reason }, { status: 503 })
  }
}
