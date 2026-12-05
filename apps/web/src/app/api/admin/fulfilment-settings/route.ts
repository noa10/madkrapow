import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'

export const runtime = 'nodejs'

/** Fulfilment switches read by the storefront and enforced by checkout. */
const FULFILMENT_COLUMNS = 'pickup_enabled, delivery_enabled'

const FulfilmentSettingsPatchSchema = z
  .object({
    pickup_enabled: z.boolean().optional(),
    delivery_enabled: z.boolean().optional(),
  })
  .strict()

const NO_STORE = { 'Cache-Control': 'no-store' }

type StoreSettingsRow = Record<string, unknown>

function serializeFulfilment(row: StoreSettingsRow) {
  return {
    // Missing/undefined means the column was never set: both default to on.
    pickup_enabled: row.pickup_enabled !== false,
    delivery_enabled: row.delivery_enabled !== false,
  }
}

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

    return NextResponse.json(serializeFulfilment(data as StoreSettingsRow), {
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
    const merged = serializeFulfilment({ ...(current as StoreSettingsRow), ...updates })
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

    const { data, error } = await auth.supabase
      .from('store_settings')
      .update(updates)
      .eq('id', (current as { id: string }).id)
      .select(FULFILMENT_COLUMNS)
      .single()

    if (error || !data) {
      console.error('[API/AdminFulfilmentSettings] Update failed:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to update fulfilment settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    // The storefront reads settings through a tagged unstable_cache; drop it so
    // the next render reflects the switch immediately.
    revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })

    return NextResponse.json(
      { success: true, settings: serializeFulfilment(data as StoreSettingsRow) },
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
