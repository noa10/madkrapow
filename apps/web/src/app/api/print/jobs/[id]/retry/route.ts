import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { retryPrintJob } from '@/lib/printing/retry'

/**
 * Requeue one failed print job from the admin order detail.
 *
 * Staff-only. The RPC is the authority on which states may transition; this
 * route only validates the id and shapes the response.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(req, ['admin', 'manager', 'cashier', 'kitchen'])
  if ('error' in auth) return auth.error

  const { id } = await params
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid print job id' }, { status: 400 })
  }

  try {
    const job = await retryPrintJob(id)
    if (!job) {
      return NextResponse.json({ error: 'Print job not found' }, { status: 404 })
    }
    return NextResponse.json({
      ok: true,
      job: { id: job.id, status: job.status, attempts: job.attempts, last_error: job.last_error },
    })
  } catch (err) {
    console.error('[Print] failed to retry job:', err)
    return NextResponse.json({ error: 'Failed to retry print job' }, { status: 500 })
  }
}
