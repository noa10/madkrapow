import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'
import {
  FULFILMENT_COLUMNS,
  normalizeFulfilment,
} from '@/lib/storefront/fulfilment'

export const runtime = 'nodejs'

const FulfilmentSettingsPatchSchema = z
  .object({
    pickup_enabled: z.boolean().optional(),
    delivery_enabled: z.boolean().optional(),
  })
  .strict()

const NO_STORE = { 'Cache-Control': 'no-store' }

type StoreSettingsRow = Record<string, unknown>

/**
 * Read the storefront fulfilment switches. Never cached: the admin card must
 * see what checkout will enforce right now.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const auth = await requireRole(req, ['admin'])
    if ('error' in auth) return auth.error

    const { data, error } = await auth.supabase
      .from('store_settings')
      .select(FULFILMENT_COLUMNS)
      // store_settings should hold one row; production also carries a demo row,
      // so pin the oldest row — the real profile checkout reads.
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (error || !data) {
      console.error('[API/AdminFulfilmentSettings] Failed to load:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to load fulfilment settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    return NextResponse.json(normalizeFulfilment(data as StoreSettingsRow), {
      headers: NO_STORE,
    })
  } catch (err) {
    console.error('[API/AdminFulfilmentSettings] GET error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}

/** Update the fulfilment switches on the singleton store_settings row. */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  try {
    const auth = await requireRole(req, ['admin'])
    if ('error' in auth) return auth.error

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON body' },
        { status: 400, headers: NO_STORE }
      )
    }

    const parsed = FulfilmentSettingsPatchSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400, headers: NO_STORE }
      )
    }

    const updates = Object.fromEntries(
      Object.entries(parsed.data).filter(([, value]) => value !== undefined)
    )

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { success: false, error: 'No fields to update' },
        { status: 400, headers: NO_STORE }
      )
    }

    const { data: current, error: readError } = await auth.supabase
      .from('store_settings')
      .select(`id, ${FULFILMENT_COLUMNS}`)
      // Same row the GET and checkout read: the oldest (real) profile.
      .order('created_at', { ascending: true })
      .limit(1)
      .single()

    if (readError || !current) {
      console.error('[API/AdminFulfilmentSettings] Failed to resolve row:', readError)
      return NextResponse.json(
        { success: false, error: 'Failed to update fulfilment settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    // Turning both off would leave the storefront with no way to order, so the
    // API refuses the state the UI also prevents.
    const merged = normalizeFulfilment({ ...(current as StoreSettingsRow), ...updates })
    if (!merged.pickup_enabled && !merged.delivery_enabled) {
      return NextResponse.json(
        {
          success: false,
          error: 'Keep at least one fulfilment method available',
          code: 'FULFILMENT_DISABLED',
        },
        { status: 400, headers: NO_STORE }
      )
    }

    // Two admins can toggle at once, and the read above is not part of the
    // update. An update that turns one method off therefore only lands while
    // the other is still on in the database; a NULL pickup_enabled counts as
    // on (`IS NOT FALSE`), matching normalizeFulfilment.
    let query = auth.supabase
      .from('store_settings')
      .update(updates)
      .eq('id', (current as { id: string }).id)

    if (updates.delivery_enabled === false) {
      query = query.not('pickup_enabled', 'is', false)
    }
    if (updates.pickup_enabled === false) {
      query = query.not('delivery_enabled', 'is', false)
    }

    const { data, error } = await query
      .select(FULFILMENT_COLUMNS)
      .maybeSingle()

    if (error) {
      console.error('[API/AdminFulfilmentSettings] Update failed:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to update fulfilment settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    if (!data) {
      // The other method was switched off between our read and this update.
      return NextResponse.json(
        {
          success: false,
          error: 'Keep at least one fulfilment method available',
          code: 'FULFILMENT_DISABLED',
        },
        { status: 409, headers: NO_STORE }
      )
    }

    // The storefront reads settings through a tagged unstable_cache; drop it so
    // the next render reflects the switch immediately.
    revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })

    return NextResponse.json(
      { success: true, settings: normalizeFulfilment(data as StoreSettingsRow) },
      { headers: NO_STORE }
    )
  } catch (err) {
    console.error('[API/AdminFulfilmentSettings] PATCH error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}
