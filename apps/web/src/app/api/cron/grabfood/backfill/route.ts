/**
 * GrabFood order backfill (cron, Bearer CRON_SECRET).
 *
 * The 2026-12-06 outage swallowed Grab's pushes before they reached the
 * database, so some orders Grab accepted and delivered have no local row at
 * all — not even a `submit_order` event. The reconcile cron reports those as
 * `missing_locally`; this endpoint repairs one.
 *
 * It reads the order from Grab's authoritative record and imports it through
 * the same `apply_channel_order` path a webhook delivery uses, then walks the
 * status forward to Grab's `orderState`. Nothing is invented locally: every
 * field comes from Grab, and the import claims an `integration_events` row so
 * the audit trail matches a delivered webhook.
 *
 * Deliberately manual (one order per call, CRON_SECRET): creating an order out
 * of a listing is a money-visible action, so a human names the order.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'
import { createGrabFoodClient } from '@/lib/grabfood/client'
import { requireGrabFoodEnabled } from '@/lib/grabfood/guard'
import {
  applyGrabStateTransitions,
  importGrabOrder,
} from '@/app/api/integrations/grabfood/webhooks/handlers'
import type { GrabSubmitOrderPayload } from '@/lib/grabfood/types'
import { env } from '@/lib/validators/env'

export const dynamic = 'force-dynamic'

/** Grab order IDs look like `001033875413-C8MFGXLBWCDKCE`. */
const ORDER_ID_PATTERN = /^[A-Za-z0-9-]{6,64}$/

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

  const disabled = requireGrabFoodEnabled()
  if (disabled) {
    return NextResponse.json({ skipped: true, reason: disabled.error })
  }

  const { searchParams } = new URL(req.url)
  const orderId = searchParams.get('orderID')?.trim() ?? ''
  if (!ORDER_ID_PATTERN.test(orderId)) {
    return NextResponse.json(
      { error: 'orderID must be a Grab order ID, e.g. 001033875413-C8MFGXLBWCDKCE' },
      { status: 400 }
    )
  }

  const merchantId = env.GRABFOOD_MERCHANT_ID
  if (!merchantId) {
    return NextResponse.json({ error: 'GRABFOOD_MERCHANT_ID is not configured' }, { status: 400 })
  }

  const supabase = getServiceClient()

  try {
    const { data: existing, error: existingError } = await supabase
      .from('channel_orders')
      .select('order_id, orders(display_code, status)')
      .eq('channel', 'grabfood')
      .eq('external_order_id', orderId)
      .maybeSingle()
    if (existingError) throw existingError

    if (existing) {
      const order = existing.orders as { display_code?: string; status?: string } | null
      return NextResponse.json({
        status: 'already_present',
        order: order?.display_code ?? existing.order_id,
        local_status: order?.status ?? null,
      })
    }

    const grab = await client.listOrders({ merchantID: merchantId, orderIDs: [orderId] })
    const grabOrder = (grab.orders ?? []).find((order) => order.orderID === orderId)
    if (!grabOrder) {
      return NextResponse.json({ status: 'not_on_grab', order: orderId }, { status: 404 })
    }

    // Without items the import would create an order with no lines, which is
    // worse than leaving the gap visible.
    if (!grabOrder.items?.length) {
      return NextResponse.json(
        { status: 'no_items', order: orderId, detail: 'Grab returned the order without items' },
        { status: 422 }
      )
    }

    const imported = await importGrabOrder(
      supabase,
      grabOrder as GrabSubmitOrderPayload,
      `backfill:${orderId}`
    )
    if (!imported.order_id) {
      return NextResponse.json(
        { status: imported.status, detail: imported.detail ?? null, order: orderId },
        { status: 502 }
      )
    }

    const { data: row, error: rowError } = await supabase
      .from('orders')
      .select('status, display_code')
      .eq('id', imported.order_id)
      .single()
    if (rowError) throw rowError

    const currentStatus = (row as { status: string }).status
    const grabState = grabOrder.orderState
    const applied = grabState
      ? await applyGrabStateTransitions(supabase, imported.order_id, currentStatus, grabState)
      : null

    return NextResponse.json({
      status: imported.status,
      order: (row as { display_code?: string }).display_code ?? imported.order_id,
      grab_state: grabState ?? null,
      local_status: applied && applied.ok ? applied.status : currentStatus,
      applied: applied?.applied ?? [],
      short_order_number: grabOrder.shortOrderNumber ?? null,
      total: Math.max(
        (grabOrder.price?.subtotal ?? 0) - (grabOrder.price?.merchantFundPromo ?? 0),
        0
      ),
    })
  } catch (error) {
    console.error('[grabfood backfill] failed', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'backfill failed' },
      { status: 500 }
    )
  }
}
