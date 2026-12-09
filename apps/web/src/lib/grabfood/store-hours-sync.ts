/**
 * Two-way GrabFood store-hours sync, with Grab as the source of truth.
 *
 * Two directions, one rule: `store_settings.operating_hours` may only ever show
 * what Grab will enforce.
 *
 *  - pushPendingHours: a staff edit staged in `grabfood_store_hours_sync` is
 *    sent to Grab. Only after Grab accepts it is the local row updated and the
 *    staged edit cleared; a rejection keeps the edit pending for retry and
 *    leaves the local mirror on Grab's schedule.
 *  - pullStoreHours: reads Grab's `openingHour` and mirrors it into
 *    `store_settings`. A staged edit Grab has not received yet is left queued
 *    (the cron pulls before it pushes); it is only dropped when Grab moved the
 *    schedule outside our sync — that is what "Grab wins" means.
 *  - ensureFreshStoreHours: the paths that decide whether to take an order
 *    refresh a stale mirror themselves. GitHub throttles the scheduled sync to a
 *    few runs a day, and a closed store must not keep taking orders because the
 *    mirror is hours old.
 *
 * Grab caps opening-hours updates at five per 24 hours, so pushes are leased
 * and counted in SQL (`claim_grabfood_store_hours_push`) rather than here; a
 * push over the cap is deferred to the next window instead of being rejected.
 */

import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGrabFoodClient, GrabFoodApiError } from './client'
import {
  grabFoodRuntimeEnabled,
  isMock,
  outboundMerchantId,
  requireGrabFoodEnabled,
} from './guard'
import {
  GRAB_OPENING_HOURS_DAILY_LIMIT,
  fromGrabOpeningHour,
  grabHoursEqual,
  toGrabOpeningHour,
} from './store-hours'
import { normalizeOperatingHours, type OperatingHours } from '@/lib/utils/operating-hours'

export interface StoreHoursSyncRow {
  desired_hours: unknown
  desired_at: string | null
  last_pulled_hours: unknown
  last_pulled_at: string | null
  last_pushed_hours: unknown
  last_pushed_at: string | null
  last_error: string | null
  attempts: number
  push_count: number
  push_window_at: string | null
}

export interface HoursSyncStatus {
  /** Local edit Grab has not accepted yet; the store follows Grab meanwhile. */
  pending: OperatingHours | null
  pendingAt: string | null
  lastPulled: OperatingHours | null
  lastPulledAt: string | null
  lastPushed: OperatingHours | null
  lastPushedAt: string | null
  lastError: string | null
  attempts: number
  pushesUsed: number
  /** Five, per Grab's documented limit. */
  pushLimit: number
  /** When the rolling window frees up, once the cap is reached. */
  windowResetsAt: string | null
}

const SYNC_TABLE = 'grabfood_store_hours_sync'

/**
 * The schedule we last knew Grab had: whichever of the last pull and the last
 * push is newer. A push counts because Grab accepting hours tells us what it
 * now enforces.
 */
function newerSchedule(row: {
  last_pulled_hours?: unknown
  last_pulled_at?: string | null
  last_pushed_hours?: unknown
  last_pushed_at?: string | null
} | null): OperatingHours | null {
  if (!row) return null
  const pulledAt = row.last_pulled_at ? new Date(row.last_pulled_at).getTime() : -1
  const pushedAt = row.last_pushed_at ? new Date(row.last_pushed_at).getTime() : -1
  if (pushedAt > pulledAt) {
    return row.last_pushed_hours ? normalizeOperatingHours(row.last_pushed_hours) : null
  }
  return row.last_pulled_hours ? normalizeOperatingHours(row.last_pulled_hours) : null
}

async function oldestStoreSettingsId(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase
    .from('store_settings')
    .select('id')
    // Production carries a demo row too; the oldest row is the real profile.
    .order('created_at', { ascending: true })
    .limit(1)
    .single()
  if (error) throw new Error(`Failed to resolve store settings: ${error.message}`)
  return (data as { id: string } | null)?.id ?? null
}

/** Write the mirror every surface reads. Not cached reads: callers revalidate. */
export async function writeStoreHoursMirror(
  supabase: SupabaseClient,
  hours: OperatingHours
): Promise<void> {
  const id = await oldestStoreSettingsId(supabase)
  if (!id) throw new Error('Store settings row is missing')
  const { error } = await supabase
    .from('store_settings')
    .update({ operating_hours: hours })
    .eq('id', id)
  if (error) throw new Error(`Failed to store operating hours: ${error.message}`)
}

/**
 * Stage a staff edit for the next push. The store is *not* updated here: until
 * Grab accepts the schedule, Grab's hours are still what customers get.
 */
export async function stageHoursUpdate(
  supabase: SupabaseClient,
  hours: OperatingHours
): Promise<void> {
  const { error } = await supabase.from(SYNC_TABLE).upsert(
    {
      singleton: true,
      desired_hours: hours,
      desired_at: new Date().toISOString(),
      attempts: 0,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'singleton' }
  )
  if (error) throw new Error(`Failed to stage operating hours: ${error.message}`)
}

/** Forget a staged edit (the admin chose Grab's schedule after all). */
export async function discardStagedHours(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase
    .from(SYNC_TABLE)
    .update({ desired_hours: null, desired_at: null, attempts: 0 })
    .eq('singleton', true)
  if (error) throw new Error(`Failed to discard staged hours: ${error.message}`)
}

export async function readSyncStatus(
  supabase: SupabaseClient
): Promise<HoursSyncStatus | null> {
  const { data, error } = await supabase
    .from(SYNC_TABLE)
    .select(
      'desired_hours, desired_at, last_pulled_hours, last_pulled_at, last_pushed_hours, last_pushed_at, last_error, attempts, push_count, push_window_at'
    )
    .eq('singleton', true)
    .maybeSingle()
  if (error) throw new Error(`Failed to read hours sync: ${error.message}`)
  if (!data) return null

  const row = data as StoreHoursSyncRow
  const windowAge = row.push_window_at
    ? Date.now() - new Date(row.push_window_at).getTime()
    : null
  const windowExpired = windowAge === null || windowAge >= 24 * 60 * 60 * 1000
  const pushesUsed = windowExpired ? 0 : row.push_count
  const windowResetsAt =
    !windowExpired &&
    pushesUsed >= GRAB_OPENING_HOURS_DAILY_LIMIT &&
    row.push_window_at
      ? new Date(
          new Date(row.push_window_at).getTime() + 24 * 60 * 60 * 1000
        ).toISOString()
      : null

  return {
    pending: row.desired_hours ? normalizeOperatingHours(row.desired_hours) : null,
    pendingAt: row.desired_at,
    lastPulled: row.last_pulled_hours
      ? normalizeOperatingHours(row.last_pulled_hours)
      : null,
    lastPulledAt: row.last_pulled_at,
    lastPushed: row.last_pushed_hours
      ? normalizeOperatingHours(row.last_pushed_hours)
      : null,
    lastPushedAt: row.last_pushed_at,
    lastError: row.last_error,
    attempts: row.attempts,
    pushesUsed,
    pushLimit: GRAB_OPENING_HOURS_DAILY_LIMIT,
    windowResetsAt,
  }
}

export interface PullResult {
  hours: OperatingHours
  warnings: string[]
  /** True when the mirror actually changed. */
  changed: boolean
  /** True when a staged edit was cleared because Grab already enforces it. */
  pendingApplied: boolean
  /** True when a staged edit was dropped because Grab changed the schedule. */
  discardedPending: boolean
}

/**
 * Read Grab's schedule and mirror it locally.
 *
 * A verified merchant ID is mandatory: pushing or reading against the wrong
 * outlet moves real orders, so an unconfigured integration is a hard error.
 */
export async function pullStoreHours(
  supabase: SupabaseClient,
  options: { now?: Date } = {}
): Promise<PullResult> {
  const disabled = requireGrabFoodEnabled()
  if (disabled) throw new Error(disabled.error)

  const merchantId = outboundMerchantId()
  if (!merchantId) throw new Error('GRABFOOD_MERCHANT_ID is not configured')

  const payload = await createGrabFoodClient().getStoreHours(merchantId)
  const mapped = fromGrabOpeningHour(payload.openingHour)
  if (!mapped) {
    throw new Error('Grab returned an unreadable store schedule; the mirror was left untouched')
  }

  const now = (options.now ?? new Date()).toISOString()
  const { data: before } = await supabase
    .from('store_settings')
    .select('operating_hours, id')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  const current = normalizeOperatingHours(
    (before as { operating_hours?: unknown } | null)?.operating_hours
  )
  const changed = !grabHoursEqual(current, mapped.hours)

  if (changed) await writeStoreHoursMirror(supabase, mapped.hours)

  // A staged edit is *not* a conflict by itself — it is simply a write Grab has
  // not received yet, so a pull must leave it queued (the cron pulls before it
  // pushes). Grab only wins when it changed the schedule outside our sync: that
  // is detected against the schedule we last knew Grab had, which is whichever
  // of the last pull and the last push is newer (a push tells us what Grab now
  // enforces just as well as a pull does). Without a baseline the edit is kept,
  // never silently dropped.
  const { data: syncRow } = await supabase
    .from(SYNC_TABLE)
    .select(
      'desired_hours, last_pulled_hours, last_pulled_at, last_pushed_hours, last_pushed_at'
    )
    .eq('singleton', true)
    .maybeSingle()
  const staged = syncRow as
    | {
        desired_hours?: unknown
        last_pulled_hours?: unknown
        last_pulled_at?: string | null
        last_pushed_hours?: unknown
        last_pushed_at?: string | null
      }
    | null
  const pending = staged?.desired_hours ?? null
  const baseline = newerSchedule(staged)

  let pendingApplied = false
  let discardedPending = false
  if (pending) {
    if (grabHoursEqual(normalizeOperatingHours(pending), mapped.hours)) {
      // Grab already enforces exactly this edit: the push landed, or the pull
      // is seeing our own write come back.
      pendingApplied = true
      await supabase
        .from(SYNC_TABLE)
        .update({ desired_hours: null, desired_at: null, attempts: 0, last_error: null })
        .eq('singleton', true)
    } else if (baseline && !grabHoursEqual(normalizeOperatingHours(baseline), mapped.hours)) {
      // Grab moved the schedule while this edit was still queued (a full 24h
      // rate-limit window can hold one for a while). Grab wins.
      discardedPending = true
      await supabase
        .from(SYNC_TABLE)
        .update({
          desired_hours: null,
          desired_at: null,
          attempts: 0,
          last_error:
            'Grab changed these hours while your edit was waiting, so the edit was dropped. Grab’s schedule is shown here.',
        })
        .eq('singleton', true)
    }
  }

  const { error: statusError } = await supabase.from(SYNC_TABLE).upsert(
    {
      singleton: true,
      last_pulled_hours: mapped.hours,
      last_pulled_at: now,
      updated_at: now,
    },
    { onConflict: 'singleton' }
  )
  if (statusError) {
    console.error('[GrabFoodStoreHours] Failed to record pull:', statusError.message)
  }

  return {
    hours: mapped.hours,
    warnings: mapped.warnings,
    changed,
    pendingApplied,
    discardedPending,
  }
}

export interface FreshnessResult {
  /** A pull ran and Grab's schedule is now mirrored locally. */
  pulled: boolean
  /** The mirror changed, so caches tagged with the store settings are stale. */
  changed: boolean
  skippedReason?: 'disabled' | 'fresh' | 'throttled'
  error?: string
}

/** How stale the mirror may be before a request refreshes it from Grab. */
const FRESHNESS_WINDOW_MS = 5 * 60 * 1000
/** Bound the extra latency a request pays for a refresh. */
const FRESHNESS_TIMEOUT_MS = 3_000
/** After a failed pull the mirror stays stale; do not retry on every request. */
const RETRY_COOLDOWN_MS = 60_000

/** Last refresh attempt on this instance (cold starts only reset the throttle). */
let lastAttemptAt = 0

/**
 * Refresh the mirror when it has gone stale, for request paths that make a
 * customer-facing decision on the hours (checkout, the staff editor).
 *
 * Grab is the source of truth but the scheduler in `.github/workflows` runs only
 * a few times a day, so the mirror is also refreshed lazily off real traffic.
 * Bounded and fail-open: a Grab outage must never block ordering, and the
 * decision then simply uses the schedule the store last knew.
 */
export async function ensureFreshStoreHours(
  supabase: SupabaseClient,
  options: { now?: Date; timeoutMs?: number } = {}
): Promise<FreshnessResult> {
  if (isMock() || !grabFoodRuntimeEnabled()) {
    return { pulled: false, changed: false, skippedReason: 'disabled' }
  }

  const now = options.now ?? new Date()
  const { data } = await supabase
    .from(SYNC_TABLE)
    .select('last_pulled_at')
    .eq('singleton', true)
    .maybeSingle()
  const lastPulledAt =
    (data as { last_pulled_at?: string | null } | null)?.last_pulled_at ?? null
  const lastPulledMs = lastPulledAt ? new Date(lastPulledAt).getTime() : 0
  if (now.getTime() - lastPulledMs < FRESHNESS_WINDOW_MS) {
    return { pulled: false, changed: false, skippedReason: 'fresh' }
  }

  // A failed pull leaves `last_pulled_at` untouched, so the staleness check
  // alone would retry on every request while Grab is down.
  if (now.getTime() - lastAttemptAt < RETRY_COOLDOWN_MS) {
    return { pulled: false, changed: false, skippedReason: 'throttled' }
  }
  lastAttemptAt = now.getTime()

  const timeoutMs = options.timeoutMs ?? FRESHNESS_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Grab store hours pull timed out')),
        timeoutMs
      )
    })
    const result = await Promise.race([pullStoreHours(supabase, { now }), timeout])
    return { pulled: true, changed: result.changed }
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Pull failed'
    console.error('[GrabFoodStoreHours] Freshness pull failed:', error)
    return { pulled: false, changed: false, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface PushResult {
  pushed: boolean
  /** Grab accepted the schedule but flagged something about it. */
  errorReasons: string[]
  skippedReason?: 'disabled' | 'nothing pending' | 'rate limited'
  hours?: OperatingHours
}

/**
 * Send a staged edit to Grab, then mirror it.
 *
 * All three "nothing happened" cases are normal cron outcomes: the integration
 * is off, no edit is pending, or a push already ran in this window.
 */
export async function pushPendingHours(
  supabase: SupabaseClient,
  _options: { now?: Date } = {}
): Promise<PushResult> {
  const disabled = requireGrabFoodEnabled()
  if (disabled) return { pushed: false, errorReasons: [], skippedReason: 'disabled' }

  const merchantId = outboundMerchantId()
  if (!merchantId) throw new Error('GRABFOOD_MERCHANT_ID is not configured')

  const token = randomUUID()
  const { data, error } = await supabase.rpc('claim_grabfood_store_hours_push', {
    p_token: token,
  })
  if (error) throw new Error(`Failed to claim hours push: ${error.message}`)
  const claim = (
    data as Array<{ desired_hours: unknown; attempts: number; desired_at: string | null }> | null
  )?.[0]
  // No claim covers three normal cases: nothing staged, another invocation
  // holds the lease, or this window's five pushes are already spent.
  if (!claim) return { pushed: false, errorReasons: [], skippedReason: 'rate limited' }

  const hours = normalizeOperatingHours(claim.desired_hours)

  let pushed = false
  let errorReasons: string[] = []
  let failure: string | null = null
  try {
    const response = await createGrabFoodClient().updateOpeningHours(
      merchantId,
      toGrabOpeningHour(hours),
      true
    )
    pushed = true
    errorReasons = response.errorReasons ?? []
  } catch (err) {
    if (err instanceof GrabFoodApiError) {
      failure = `Grab rejected the hours (${err.status}): ${err.message}`
    } else {
      failure = err instanceof Error ? err.message : 'Push failed'
    }
  }

  if (pushed) {
    // Grab now enforces this schedule; bring the mirror (and checkout) with it.
    await writeStoreHoursMirror(supabase, hours)
  }

  const { data: finished, error: finishError } = await supabase.rpc(
    'finish_grabfood_store_hours_push',
    {
      p_token: token,
      p_desired_at: claim.desired_at,
      p_success: pushed,
      p_pushed: pushed ? hours : null,
      p_error: failure ?? (errorReasons.length > 0 ? errorReasons.join(', ') : null),
    }
  )
  if (finishError || !finished) {
    console.error(
      '[GrabFoodStoreHours] Failed to record push:',
      finishError?.message ?? 'lease expired'
    )
  }

  if (failure) throw new Error(failure)

  return { pushed: true, errorReasons, hours }
}
