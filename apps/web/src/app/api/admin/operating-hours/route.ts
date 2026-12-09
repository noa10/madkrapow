import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { requireRole } from '@/lib/admin/require-role'
import {
  type OperatingHours,
  normalizeOperatingHours,
  timeToMinutes,
} from '@/lib/utils/operating-hours'
import { discardStagedHours, ensureFreshStoreHours, pushPendingHours, readSyncStatus, stageHoursUpdate } from '@/lib/grabfood/store-hours-sync'
import { expectedGrabMerchantId, grabFoodRuntimeEnabled, isMock } from '@/lib/grabfood/guard'
import { scheduleAfterResponse } from '@/lib/grabfood/schedule'
import { getServiceClient } from '@/lib/supabase/server'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'

export const runtime = 'nodejs'

const TimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM in 24-hour store time')

const DaySchema = z
  .object({
    open: TimeSchema,
    close: TimeSchema,
    /** Optional second service window: lunch first, then dinner. */
    open2: TimeSchema.optional(),
    close2: TimeSchema.optional(),
  })
  .strict()
  .refine((day) => timeToMinutes(day.open)! < timeToMinutes(day.close)!, {
    message: 'Closing time must be after opening time',
    path: ['close'],
  })
  .refine((day) => (day.open2 === undefined) === (day.close2 === undefined), {
    message: 'Set both times of the second window, or neither',
    path: ['open2'],
  })
  .refine(
    (day) => day.open2 === undefined || day.open2 >= day.close,
    {
      message: 'The second window cannot start before the first one closes',
      path: ['open2'],
    }
  )
  .refine(
    (day) =>
      // HH:MM strings compare correctly for zero-padded 24-hour times.
      day.open2 === undefined ||
      (day.close2 !== undefined && day.open2 < day.close2),
    {
      message: 'Closing time must be after opening time',
      path: ['close2'],
    }
  )
  .nullable()

const HoursSchema = z
  .object({
    mon: DaySchema,
    tue: DaySchema,
    wed: DaySchema,
    thu: DaySchema,
    fri: DaySchema,
    sat: DaySchema,
    sun: DaySchema,
  })
  .strict()
  .refine((hours) => Object.values(hours).some((day) => day !== null), {
    message: 'Keep at least one open day',
  })

const OperatingHoursPatchSchema = z
  .object({
    hours: HoursSchema,
    /** Clear a staged edit and accept Grab's current schedule. */
    discard: z.boolean().optional(),
  })
  .strict()

const NO_STORE = { 'Cache-Control': 'no-store' }

type StoreSettingsRow = Record<string, unknown>

/**
 * Where the hours shown here come from.
 *
 * With GrabFood live, Grab owns the schedule: `store_settings.operating_hours`
 * is a mirror of Grab's `openingHour`, and a save is staged for the next push
 * instead of written locally. Otherwise — mock mode (no real Grab schedule) or
 * an integration without a verified outlet — the store is its own source of
 * truth and saves apply at once. Staging against a missing merchant ID would
 * queue an edit no push can ever deliver.
 */
function hoursSource(): 'grabfood' | 'store_settings' {
  if (isMock() || !grabFoodRuntimeEnabled()) return 'store_settings'
  return expectedGrabMerchantId() ? 'grabfood' : 'store_settings'
}

async function readMirror(
  supabase: SupabaseClient
): Promise<{ hours: OperatingHours; updatedAt: string | null } | null> {
  const { data, error } = await supabase
    .from('store_settings')
    .select('operating_hours, updated_at')
    // store_settings should hold one row; production also carries a demo row,
    // so pin the oldest row — the real profile checkout reads.
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error || !data) {
    console.error('[API/AdminOperatingHours] Failed to load:', error)
    return null
  }

  const row = data as StoreSettingsRow
  return {
    hours: normalizeOperatingHours(row.operating_hours),
    updatedAt: (row.updated_at as string | null) ?? null,
  }
}

/**
 * Read the store operating hours in store time, plus what Grab will enforce.
 * Never cached: the editor must show what checkout will enforce right now.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const auth = await requireRole(req, ['admin', 'manager'])
    if ('error' in auth) return auth.error

    const source = hoursSource()

    // The editor must show what Grab enforces right now, and the scheduled sync
    // only runs a few times a day, so refresh a stale mirror before reading it.
    if (source === 'grabfood') {
      const fresh = await ensureFreshStoreHours(auth.supabase)
      if (fresh.changed) revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })
    }

    const mirror = await readMirror(auth.supabase)
    if (!mirror) {
      return NextResponse.json(
        { success: false, error: 'Failed to load operating hours' },
        { status: 500, headers: NO_STORE }
      )
    }

    const sync =
      source === 'grabfood' ? await readSyncStatus(auth.supabase) : null

    return NextResponse.json(
      { hours: mirror.hours, source, mirrorUpdatedAt: mirror.updatedAt, sync },
      { headers: NO_STORE }
    )
  } catch (err) {
    console.error('[API/AdminOperatingHours] GET error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}

/**
 * Save the weekly hours.
 *
 * With GrabFood live this only *stages* the edit: Grab has to accept it first,
 * so the mirror (and therefore checkout) keeps showing Grab's schedule until a
 * push succeeds. A push is attempted straight after the response, with the
 * scheduled sync as the backstop. Otherwise the store is its own source of truth
 * and the update lands immediately.
 */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  try {
    const auth = await requireRole(req, ['admin', 'manager'])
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

    const parsed = OperatingHoursPatchSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400, headers: NO_STORE }
      )
    }

    const hours = normalizeOperatingHours(
      parsed.data.hours as unknown as OperatingHours
    )
    if (!Object.values(hours).some((day) => day !== null)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Keep at least one open day',
          code: 'NO_OPEN_DAYS',
        },
        { status: 400, headers: NO_STORE }
      )
    }

    const source = hoursSource()

    if (source === 'grabfood') {
      if (parsed.data.discard) {
        await discardStagedHours(auth.supabase)
        return NextResponse.json(
          { success: true, applied: false, source, discarded: true },
          { headers: NO_STORE }
        )
      }

      // Grab enforces its own schedule, so nothing customer-facing changes
      // here; the edit applies once Grab accepts it. Push straight after the
      // response so a save does not wait for the scheduled sync to come round,
      // and let that sync retry whatever this attempt could not deliver.
      await stageHoursUpdate(auth.supabase, hours)
      scheduleAfterResponse(async () => {
        try {
          const result = await pushPendingHours(getServiceClient())
          if (result.pushed) revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })
        } catch (err) {
          console.error(
            '[API/AdminOperatingHours] Push after save failed:',
            err instanceof Error ? err.message : err
          )
        }
      })
      return NextResponse.json(
        { success: true, applied: false, source, pending: hours },
        { headers: NO_STORE }
      )
    }

    const { data: current, error: readError } = await auth.supabase
      .from('store_settings')
      .select('id')
      // Same row the GET and checkout read: the oldest (real) profile.
      .order('created_at', { ascending: true })
      .limit(1)
      .single()

    if (readError || !current) {
      console.error('[API/AdminOperatingHours] Failed to resolve row:', readError)
      return NextResponse.json(
        { success: false, error: 'Failed to update operating hours' },
        { status: 500, headers: NO_STORE }
      )
    }

    const { data, error } = await auth.supabase
      .from('store_settings')
      .update({ operating_hours: hours })
      .eq('id', (current as { id: string }).id)
      .select('operating_hours')
      .maybeSingle()

    if (error) {
      console.error('[API/AdminOperatingHours] Update failed:', error)
      return NextResponse.json(
        { success: false, error: 'Failed to update operating hours' },
        { status: 500, headers: NO_STORE }
      )
    }

    if (!data) {
      return NextResponse.json(
        { success: false, error: 'Failed to update operating hours' },
        { status: 409, headers: NO_STORE }
      )
    }

    // The storefront and checkout read settings through a tagged
    // unstable_cache; drop it so the next request enforces the new hours.
    revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })

    return NextResponse.json(
      {
        success: true,
        hours: normalizeOperatingHours(
          (data as StoreSettingsRow).operating_hours
        ),
      },
      { headers: NO_STORE }
    )
  } catch (err) {
    console.error('[API/AdminOperatingHours] PATCH error:', err)
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE }
    )
  }
}
