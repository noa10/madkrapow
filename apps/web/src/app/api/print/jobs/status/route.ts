import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { getServiceClient } from '@/lib/supabase/server'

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

  try {
    const supabase = getServiceClient()
    const { data, error } = await supabase.rpc('get_print_jobs', { p_order_id: orderId })
    if (error) throw new Error(error.message)
    return NextResponse.json({ ok: true, jobs: (data ?? []).slice(0, 20) })
  } catch (err) {
    console.error('[Print] failed to load print jobs:', err)
    return NextResponse.json({ error: 'Failed to load print jobs' }, { status: 500 })
  }
}
