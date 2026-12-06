import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { requireRole } from '@/lib/admin/require-role'
import { STORE_BRANDING_CACHE_TAG } from '@/lib/storefront/cache-tags'
import {
  NOTICE_COLUMNS,
  NoticePatchSchema,
  toNoticeColumns,
  toNoticeWire,
} from '@/lib/storefront/notice'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * Read the homepage notice bar settings. Never cached: the admin card must
 * show what the storefront is about to render, not a stale minute-old copy.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const auth = await requireRole(req, ['admin'])
    if ('error' in auth) return auth.error

    const { data, error } = await auth.supabase
      .from('store_branding')
      .select(`id, ${NOTICE_COLUMNS}`)
      // Oldest row is the real profile; production also carries extra rows.
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (error || !data) {
      console.error('[API/AdminNoticeSettings] Failed to load:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to load notice settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    return NextResponse.json(
      { success: true, settings: toNoticeWire(data) },
      { headers: NO_STORE }
    )
  } catch (err) {
    console.error('[API/AdminNoticeSettings] GET error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}

/** Update the notice bar on the canonical store_branding row. */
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

    const parsed = NoticePatchSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400, headers: NO_STORE }
      )
    }

    const columns = toNoticeColumns(parsed.data)
    if (Object.keys(columns).length === 0) {
      return NextResponse.json(
        { success: false, error: 'No fields to update' },
        { status: 400, headers: NO_STORE }
      )
    }

    const { data: current, error: readError } = await auth.supabase
      .from('store_branding')
      .select('id')
      .order('created_at', { ascending: true })
      .limit(1)
      .single()

    if (readError || !current) {
      console.error('[API/AdminNoticeSettings] Failed to resolve row:', readError)
      return NextResponse.json(
        { success: false, error: 'Failed to update notice settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    const { data, error } = await auth.supabase
      .from('store_branding')
      .update({ ...columns, updated_at: new Date().toISOString() })
      .eq('id', current.id)
      .select(NOTICE_COLUMNS)
      .single()

    if (error || !data) {
      console.error('[API/AdminNoticeSettings] Failed to update:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to update notice settings' },
        { status: 500, headers: NO_STORE }
      )
    }

    // The homepage reads the bar through unstable_cache; without this the
    // admin's change would take up to a minute to appear.
    revalidateTag(STORE_BRANDING_CACHE_TAG, { expire: 0 })

    return NextResponse.json(
      { success: true, settings: toNoticeWire(data) },
      { headers: NO_STORE }
    )
  } catch (err) {
    console.error('[API/AdminNoticeSettings] PATCH error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}
