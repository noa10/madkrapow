import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/admin/require-role'
import { getServiceClient } from '@/lib/supabase/server'
import { env } from '@/lib/validators/env'

export const dynamic = 'force-dynamic'

/**
 * Print queue metrics for the admin dashboard.
 *
 * Staff-only and service-role backed, like the per-order print status. While
 * PRINT_JOBS_V2 is off the dashboard is intentionally empty instead of showing
 * a frozen queue.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(req, ['admin', 'manager'])
  if ('error' in auth) return auth.error

  if (!env.PRINT_JOBS_V2) {
    return NextResponse.json({ ok: true, enabled: false, metrics: null })
  }

  try {
    const supabase = getServiceClient()
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { data, error } = await supabase.rpc('get_print_job_metrics', { p_since: since })
    if (error) throw new Error(error.message)
    return NextResponse.json({ ok: true, enabled: true, metrics: data })
  } catch (err) {
    console.error('[Print] failed to load print metrics:', err)
    return NextResponse.json({ error: 'Failed to load print metrics' }, { status: 500 })
  }
}
