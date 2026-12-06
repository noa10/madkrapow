/**
 * GrabFood reconciliation (cron, Bearer CRON_SECRET).
 *
 * Uses Grab's documented List Orders contract: merchantID + date + page,
 * paging until `more` is false. Grab caps the window at 30 days and may cache
 * results for up to 30 minutes. The local day boundary is Malaysia time
 * (UTC+8), not UTC.
 *
 * Two jobs, both driven by Grab's authoritative record:
 *   1. Money — subtotal/discount/total must match the local order.
 *   2. Status — a Push Order State callback can be lost (the 2026-12-06
 *      outage swallowed every push for two orders and left them in `ready`
 *      forever). Any local GrabFood order still ahead of Grab's `orderState` is
 *      caught up through the same chain the webhook uses.
 *
 * It also reports `stale_ready`: GrabFood tickets sitting in `ready` well past
 * Grab's own max ready time. Those are the ones no callback will ever close.
 *
 * List Orders is not available in Grab's staging environment; a staging run
 * therefore returns 409 unless ?force=1 is passed.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'
import { createGrabFoodClient } from '@/lib/grabfood/client'
import { requireGrabFoodEnabled } from '@/lib/grabfood/guard'
import { isGrabStateAhead } from '@/lib/grabfood/types'
import { applyGrabStateTransitions } from '@/app/api/integrations/grabfood/webhooks/handlers'
import { env } from '@/lib/validators/env'

export const dynamic = 'force-dynamic'

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 86_400_000
/**
 * A `ready` ticket this long past Grab's max ready time is worth looking at —
 * but `maxOrderReadyTime` is Grab's food-ready deadline, not a rider
 * assignment, so on a busy night this is normal. Reported as a warning.
 */
const STALE_READY_MINUTES = 60
/**
 * This far past the deadline is not a busy night: no callback is coming and
 * the ticket needs a human. The workflow fails the run on these.
 */
const CRITICAL_READY_MINUTES = 180
/** Statuses a Grab push can still move out of. */
const NON_TERMINAL = ['pending', 'paid', 'accepted', 'preparing', 'ready', 'picked_up']

function mytDate(offsetDays = 0): string {
  return new Date(Date.now() + MYT_OFFSET_MS + offsetDays * DAY_MS).toISOString().slice(0, 10)
}

function mytDayBounds(date: string): { startUtc: string; endUtc: string } {
  const start = new Date(`${date}T00:00:00+08:00`)
  return {
    startUtc: start.toISOString(),
    endUtc: new Date(start.getTime() + DAY_MS).toISOString(),
  }
}

interface ReconcileRow {
  external_order_id: string
  external_order_number: string | null
  external_status: string | null
  orders:
    | {
        id: string
        status: string
        subtotal_cents: number
        discount_cents: number
        total_cents: number
      }
    | Array<{
        id: string
        status: string
        subtotal_cents: number
        discount_cents: number
        total_cents: number
      }>
    | null
}

function localOrder(row: ReconcileRow) {
  return Array.isArray(row.orders) ? row.orders[0] : row.orders
}

interface DateReport {
  date: string
  grab_orders: number
  local_orders: number
  /**
   * A Grab order with no local record. Reported with the little Grab tells us
   * so the alert names the order rather than a bare ID nobody can place.
   */
  missing_locally: Array<{
    order: string
    short_order_number: string | null
    state: string | null
    order_time: string | null
    total: number
  }>
  missing_on_grab: string[]
  mismatches: Array<{
    order: string
    field: 'subtotal' | 'discount' | 'total'
    grab: number
    local: number
  }>
  status_fixes: Array<{ order: string; from: string; to: string; grab_state: string }>
  status_conflicts: Array<{ order: string; status: string; grab_state: string; reason: string }>
  /** Writes that failed outright — never silently swallowed. */
  errors: string[]
}

async function reconcileDate(
  grabOrders: Map<
    string,
    {
      orderState?: string
      shortOrderNumber?: string
      orderTime?: string
      submitTime?: string
      price?: { subtotal?: number; merchantFundPromo?: number }
    }
  >,
  date: string,
  supabase: ReturnType<typeof getServiceClient>
): Promise<DateReport | { error: string }> {
  const { startUtc, endUtc } = mytDayBounds(date)

  const { data: localRows, error } = await supabase
    .from('channel_orders')
    .select(
      'external_order_id, external_order_number, external_status, orders(id, status, subtotal_cents, discount_cents, total_cents)'
    )
    .eq('channel', 'grabfood')
    .gte('created_at', startUtc)
    .lt('created_at', endUtc)

  if (error) return { error: `Local query failed: ${error.message}` }

  const localById = new Map(
    ((localRows ?? []) as unknown as ReconcileRow[]).map((row) => [row.external_order_id, row])
  )

  const report: DateReport = {
    date,
    grab_orders: grabOrders.size,
    local_orders: localById.size,
    missing_locally: [],
    missing_on_grab: [],
    mismatches: [],
    status_fixes: [],
    status_conflicts: [],
    errors: [],
  }

  for (const [orderId, grabOrder] of grabOrders) {
    const local = localById.get(orderId)
    if (!local) {
      report.missing_locally.push({
        order: orderId,
        short_order_number: grabOrder.shortOrderNumber ?? null,
        state: grabOrder.orderState ?? null,
        order_time: grabOrder.orderTime ?? grabOrder.submitTime ?? null,
        total: Math.max(
          (grabOrder.price?.subtotal ?? 0) - (grabOrder.price?.merchantFundPromo ?? 0),
          0
        ),
      })
      continue
    }
    const order = localOrder(local)
    if (!order) continue
    const grabSubtotal = grabOrder.price?.subtotal ?? 0
    const grabDiscount = grabOrder.price?.merchantFundPromo ?? 0
    const grabTotal = Math.max(grabSubtotal - grabDiscount, 0)
    const label = local.external_order_number ?? orderId

    if (Math.abs(grabSubtotal - order.subtotal_cents) > 0) {
      report.mismatches.push({
        order: label,
        field: 'subtotal',
        grab: grabSubtotal,
        local: order.subtotal_cents,
      })
    }
    if (Math.abs(grabDiscount - order.discount_cents) > 0) {
      report.mismatches.push({
        order: label,
        field: 'discount',
        grab: grabDiscount,
        local: order.discount_cents,
      })
    }
    if (Math.abs(grabTotal - order.total_cents) > 0) {
      report.mismatches.push({ order: label, field: 'total', grab: grabTotal, local: order.total_cents })
    }

    // Status repair. A lost callback leaves the local order behind Grab; the
    // same forward-only chain the webhook uses catches it up.
    const grabState = grabOrder.orderState
    if (!grabState) continue

    // `external_status` is the last Grab state we recorded. A dropped event
    // leaves it behind even when the order itself is already terminal, so
    // refresh it — but only forwards: List Orders may answer from a cache up to
    // 30 minutes old, and this value is what the admin delivery card shows.
    if (isGrabStateAhead(grabState, local.external_status)) {
      const { error: statusError } = await supabase
        .from('channel_orders')
        .update({ external_status: grabState })
        .eq('channel', 'grabfood')
        .eq('external_order_id', orderId)
      if (statusError) {
        console.error('[GrabFood Reconcile] external_status update failed:', statusError.message)
        report.errors.push(`${label}: external_status update failed: ${statusError.message}`)
      }
    }

    if (!NON_TERMINAL.includes(order.status)) continue
    try {
      const applied = await applyGrabStateTransitions(supabase, order.id, order.status, grabState)
      if (applied.ok) {
        if (applied.applied.length > 0) {
          report.status_fixes.push({
            order: label,
            from: order.status,
            to: applied.status,
            grab_state: grabState,
          })
        }
      } else {
        report.status_conflicts.push({
          order: label,
          status: order.status,
          grab_state: grabState,
          reason: applied.reason,
        })
      }
    } catch (err) {
      report.status_conflicts.push({
        order: label,
        status: order.status,
        grab_state: grabState,
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }

  for (const orderId of localById.keys()) {
    if (!grabOrders.has(orderId)) report.missing_on_grab.push(orderId)
  }

  return report
}

/**
 * GrabFood tickets stranded in `ready`. Grab never re-pushes a state we already
 * failed to record, so these need an operator (or the repair above) to close.
 */
async function staleReadyOrders(supabase: ReturnType<typeof getServiceClient>) {
  const { data, error } = await supabase
    .from('orders')
    .select('id, display_code, created_at, channel_orders(raw_payload)')
    .eq('source', 'grabfood')
    .eq('status', 'ready')
    .order('created_at', { ascending: true })
    .limit(50)

  if (error) throw error

  const now = Date.now()
  return (data ?? [])
    .map((row) => {
      const channel = Array.isArray(row.channel_orders) ? row.channel_orders[0] : row.channel_orders
      const raw = (channel as { raw_payload?: Record<string, unknown> } | null)?.raw_payload
      const estimation = raw?.orderReadyEstimation as { maxOrderReadyTime?: string } | undefined
      const deadline = estimation?.maxOrderReadyTime
        ? new Date(estimation.maxOrderReadyTime).getTime()
        : new Date(row.created_at as string).getTime()
      return {
        order: (row.display_code as string) ?? (row.id as string),
        minutes_late: Math.round((now - deadline) / 60_000),
      }
    })
    .filter((row) => row.minutes_late >= STALE_READY_MINUTES)
    .map((row) => ({ ...row, critical: row.minutes_late >= CRITICAL_READY_MINUTES }))
}

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get('authorization')
  const cronSecret = env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const client = createGrabFoodClient()
  if (client.isMock) {
    return NextResponse.json({ skipped: true, message: 'GrabFood is in mock mode' })
  }

  // Same kill switch the Push webhook and the replay cron honour. Reading
  // Grab's record and moving local orders while the integration is switched
  // off is exactly the asymmetry that lets a disabled integration keep acting.
  const disabled = requireGrabFoodEnabled()
  if (disabled) {
    return NextResponse.json({ skipped: true, reason: disabled.error })
  }

  const { searchParams } = new URL(req.url)
  const requested = searchParams.get('date')
  const force = searchParams.get('force') === '1'

  // A lost callback is only visible until Grab's record moves on, so the cron
  // covers today and yesterday by default.
  const dates = requested ? [requested] : [mytDate(0), mytDate(-1)]

  for (const date of dates) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(new Date(`${date}T00:00:00+08:00`).getTime())
    ) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
    }
    // Grab only exposes the past 30 days (today inclusive).
    if (date < mytDate(-30) || date > mytDate(0)) {
      return NextResponse.json(
        { error: 'date must be within the last 30 days (Malaysia time)' },
        { status: 400 }
      )
    }
  }
  if (env.GRABFOOD_ENV === 'staging' && !force) {
    return NextResponse.json(
      {
        error:
          'List Orders is unavailable in Grab staging. Validate pagination logic with fixtures and run the real check in the controlled production pilot (or pass ?force=1).',
      },
      { status: 409 }
    )
  }

  const merchantId = env.GRABFOOD_MERCHANT_ID
  if (!merchantId) {
    return NextResponse.json({ error: 'GRABFOOD_MERCHANT_ID is not configured' }, { status: 400 })
  }

  const supabase = getServiceClient()

  try {
    const reports: DateReport[] = []
    for (const date of dates) {
      const grab = await client.listAllOrders(merchantId, date)
      const grabOrders = new Map(
        (grab.orders ?? []).map((order) => [order.orderID, order])
      )
      const report = await reconcileDate(grabOrders, date, supabase)
      if ('error' in report) {
        return NextResponse.json({ error: report.error }, { status: 500 })
      }
      reports.push(report)
    }

    const staleReady = await staleReadyOrders(supabase)
    const clean = reports.every(
      (report) =>
        report.missing_locally.length === 0 &&
        report.missing_on_grab.length === 0 &&
        report.mismatches.length === 0 &&
        report.status_conflicts.length === 0 &&
        report.errors.length === 0
    )

    return NextResponse.json({
      // A ticket merely past its ready deadline is a warning, not a failure —
      // only a `critical` one means no callback is coming.
      ok: clean && !staleReady.some((row) => row.critical),
      dates,
      reports,
      status_fixes: reports.flatMap((report) => report.status_fixes),
      stale_ready: staleReady,
    })
  } catch (err) {
    console.error('[GrabFood Reconcile] failed:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    )
  }
}
