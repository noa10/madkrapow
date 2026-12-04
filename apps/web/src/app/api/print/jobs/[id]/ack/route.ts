import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { ackPrintJob } from '@/lib/printing/ack'
import { isBridgeRequest } from '@/lib/printing/bridge-auth'

/**
 * Acknowledge a claimed print job.
 *
 * The bridge and the merchant app call this after the printer reports success
 * or failure. A success marks the job printed exactly once; a failure leaves it
 * retryable with server-side backoff.
 *
 * Auth: bridge bearer (PRINT_BRIDGE_SECRET) OR a staff session
 * (admin/manager/cashier/kitchen).
 */
const ackSchema = z.object({
  success: z.boolean(),
  error: z.string().max(2000).optional(),
  // Lease token from the claim response. Required: without it the ack is a
  // no-op, so reject early instead of silently leaving the job leased.
  claim_token: z.string().uuid(),
})

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const isBridge = isBridgeRequest(req.headers.get('authorization'))
  if (!isBridge) {
    const auth = await requireRole(req, ['admin', 'manager', 'cashier', 'kitchen'])
    if ('error' in auth) return auth.error
  }

  const { id } = await params
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid print job id' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const parsed = ackSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid acknowledgement', issues: parsed.error.flatten() },
      { status: 400 }
    )
  }

  try {
    const job = await ackPrintJob(
      id,
      parsed.data.success,
      parsed.data.error ?? null,
      parsed.data.claim_token
    )
    if (!job) {
      return NextResponse.json({ error: 'Print job not found' }, { status: 404 })
    }
    return NextResponse.json({
      ok: true,
      job: {
        id: job.id,
        status: job.status,
        attempts: job.attempts,
        last_error: job.last_error,
      },
    })
  } catch (err) {
    console.error('[Print] failed to acknowledge job:', err)
    return NextResponse.json({ error: 'Failed to acknowledge print job' }, { status: 500 })
  }
}
