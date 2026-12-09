import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { getServiceClient } from '@/lib/supabase/server'
import { GrabFoodApiError } from '@/lib/grabfood/client'
import { requireGrabFoodEnabled } from '@/lib/grabfood/guard'
import { pullStoreHours, pushPendingHours } from '@/lib/grabfood/store-hours-sync'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'
import { env } from '@/lib/validators/env'

export const dynamic = 'force-dynamic'

/**
 * Reconcile the store's working hours with GrabFood.
 *
 * Grab is the source of truth, so every tick pulls its schedule into
 * `store_settings` (the row web, mobile and the bots all read), then pushes any
 * staff edit Grab has not accepted yet. Pull runs first so a rejected push
 * leaves the mirror on Grab's hours rather than on the edit; a pull only clears
 * a staged edit once Grab already enforces it.
 */
export async function POST(req: NextRequest) {
  if (!env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const disabled = requireGrabFoodEnabled()
  if (disabled) {
    return NextResponse.json({ pulled: false, pushed: false, skipped: true, reason: 'disabled' })
  }
  if (!env.GRABFOOD_MERCHANT_ID) {
    return NextResponse.json({ error: 'GRABFOOD_MERCHANT_ID is not configured' }, { status: 400 })
  }

  const db = getServiceClient()
  const pulledAt = new Date().toISOString()

  let pulled = false
  let warnings: string[] = []
  let pendingApplied = false
  let discardedPending = false
  let pullError: string | null = null
  try {
    const result = await pullStoreHours(db)
    pulled = true
    warnings = result.warnings
    pendingApplied = result.pendingApplied
    discardedPending = result.discardedPending
    if (result.changed || result.pendingApplied || result.discardedPending) {
      revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })
    }
  } catch (err) {
    pullError = err instanceof Error ? err.message : 'Pull failed'
    console.error('[Cron/GrabFoodStoreHours] Pull failed:', pullError)
  }

  // A pull failure is not a reason to skip the push: Grab may have accepted the
  // staged hours already, and the push path mirrors them itself.
  let pushed = false
  let errorReasons: string[] = []
  let skippedReason: string | undefined
  let pushError: string | null = null
  try {
    const result = await pushPendingHours(db)
    pushed = result.pushed
    errorReasons = result.errorReasons
    skippedReason = result.skippedReason
    if (result.pushed) revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })
  } catch (err) {
    pushError = err instanceof Error ? err.message : 'Push failed'
    // Grab's documented "ongoing order" rejection is expected and retried.
    const expected = err instanceof GrabFoodApiError && err.status === 409
    if (!expected) {
      console.error('[Cron/GrabFoodStoreHours] Push failed:', pushError)
    }
  }

  if (pullError && pushError) {
    return NextResponse.json(
      { error: 'Store hours sync failed', pullError, pushError },
      { status: 502 }
    )
  }
  if (pushError) {
    return NextResponse.json({ pulled, pushed: false, error: pushError }, { status: 502 })
  }

  return NextResponse.json({
    pulled,
    pulledAt,
    warnings,
    pendingApplied,
    discardedPending,
    pushed,
    errorReasons,
    ...(skippedReason ? { skippedReason } : {}),
    ...(pullError ? { pullError } : {}),
  })
}
