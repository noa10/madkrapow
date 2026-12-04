import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'

/**
 * Print-job status for one order (admin/order-detail API).
 *
 * Staff-only: print jobs are internal queue state and are read with the
 * service-role key, so an anonymous caller must never reach this.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(req, ['admin', 'manager', 'cashier', 'kitchen'])
  if ('error' in auth) return auth.error

  const orderId = new URL(req.url).searchParams.get('order_id')
  if (!orderId || !z.string().uuid().safeParse(orderId).success) {
    return NextResponse.json({ error: 'A valid order_id is required' }, { status: 400 })
  }

  // `enabled` lets the admin card disappear entirely while the queue is off.
  // The trigger still enqueues rows in that mode, but nothing claims them, so
  // rendering "Pending" would be a lie that polls forever. Skip the queue
  // query entirely: the client discards the jobs, and an RPC failure must not
  // turn an intentionally disabled feature into a visible error card.
  if (!env.PRINT_JOBS_V2) {
    return NextResponse.json({ ok: true, enabled: false, jobs: [] })
  }

  try {
    const supabase = getServiceClient()
    const { data, error } = await supabase.rpc('get_print_jobs', { p_order_id: orderId })
    if (error) throw new Error(error.message)
    return NextResponse.json({
      ok: true,
      enabled: true,
      // The lease token authorises an ack; staff sessions must never see it,
      // or any device could ack a job another device is still printing.
      jobs: (data ?? [])
        .slice(0, 20)
        .map(({ claim_token: _claimToken, ...job }: Record<string, unknown>) => job),
    })
  } catch (err) {
    console.error('[Print] failed to load print jobs:', err)
    return NextResponse.json({ error: 'Failed to load print jobs' }, { status: 500 })
  }
}
