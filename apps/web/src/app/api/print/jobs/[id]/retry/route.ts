import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { resolveUncertainPrintJob, retryPrintJob } from '@/lib/printing/retry'
import { isUncertainPrint } from '@/lib/printing/outcome'

const reviewSchema = z.object({
  resolution: z.enum(['reprint', 'verified_printed']),
  expected_updated_at: z.string().datetime({ offset: true }),
}).strict()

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

  let review: z.infer<typeof reviewSchema> | undefined
  try {
    const body = await req.text()
    if (body.trim()) review = reviewSchema.parse(JSON.parse(body))
  } catch {
    return NextResponse.json({ error: 'Invalid print review' }, { status: 400 })
  }
  try {
    const job = review
      ? await resolveUncertainPrintJob(id, review.resolution, review.expected_updated_at)
      : await retryPrintJob(id)
    if (!job) {
      return NextResponse.json({ error: 'Print job not found' }, { status: 404 })
    }
    if (job.status === 'failed' && isUncertainPrint(job.last_error)) {
      return NextResponse.json({
        error: review
          ? 'This print cannot be resolved from the current view. Refresh and inspect the printer.'
          : 'Check the printer and explicitly resolve this uncertain print.',
      }, { status: 409 })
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
