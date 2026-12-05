import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/admin/require-role'
import { getServiceClient } from '@/lib/supabase/server'

/**
 * Current Grab Mark Ready claim for an order.
 *
 * The order detail page polls this to show whether Grab has been told the
 * order is ready. It is deliberately read-only: retrying goes through the
 * existing integration route, which owns the once-only and uncertainty rules.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const guard = await requireRole(req, ['admin', 'manager', 'kitchen', 'cashier'])
    if ('error' in guard) return guard.error

    const supabase = getServiceClient()
    const { data: channelOrder, error: channelError } = await supabase
      .from('channel_orders')
      .select('external_order_id, orders(status)')
      .eq('order_id', id)
      .eq('channel', 'grabfood')
      .maybeSingle()

    if (channelError) {
      console.error('[Grab Ready Status] Channel lookup failed:', channelError)
      return NextResponse.json({ error: 'Could not load the Grab order.' }, { status: 503 })
    }
    if (!channelOrder) {
      return NextResponse.json({ error: 'Not a GrabFood order' }, { status: 404 })
    }

    const { data: claim, error: claimError } = await supabase
      .from('grabfood_ready_claims')
      .select('state, updated_at')
      .eq('order_id', id)
      .maybeSingle()

    if (claimError) {
      console.error('[Grab Ready Status] Claim lookup failed:', claimError)
      return NextResponse.json({ error: 'Could not load the Grab notification state.' }, { status: 503 })
    }

    const order = Array.isArray(channelOrder.orders)
      ? channelOrder.orders[0]
      : channelOrder.orders
    const state = (claim?.state ?? 'none') as 'none' | 'pending' | 'sent' | 'failed' | 'uncertain'
    const updatedAt = claim?.updated_at ?? null
    const stale = state === 'pending'
      && updatedAt != null
      && Date.now() - Date.parse(updatedAt) > 120_000
    const needsReview = state === 'none' || state === 'failed' || state === 'uncertain' || stale
    const orderStatus = order?.status ?? null

    return NextResponse.json({
      source: 'grabfood',
      orderStatus,
      state,
      updatedAt,
      stale,
      needsReview,
      canRetry: needsReview && orderStatus === 'ready',
    })
  } catch (error) {
    console.error('[Grab Ready Status] Unexpected error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
