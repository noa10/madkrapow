import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Storefront fulfilment switches.
 *
 * `store_settings` is a singleton by intent, but production also carries a
 * demo row, so every read pins the oldest row — the same one the admin card
 * writes. A read without `ORDER BY` is not stable after an `UPDATE`, which
 * would let the storefront and the admin card disagree about the switches.
 */
export type FulfilmentSettings = {
  pickup_enabled: boolean
  delivery_enabled: boolean
}

/** Columns shared by the admin card, the storefront reads and checkout. */
export const FULFILMENT_COLUMNS = 'pickup_enabled, delivery_enabled'

export const FULFILMENT_ENABLED: FulfilmentSettings = {
  pickup_enabled: true,
  delivery_enabled: true,
}

type FulfilmentRow = {
  pickup_enabled?: boolean | null
  delivery_enabled?: boolean | null
}

/** Missing/undefined means the column was never set: both default to on. */
export function normalizeFulfilment(
  row: FulfilmentRow | null | undefined
): FulfilmentSettings {
  return {
    pickup_enabled: row?.pickup_enabled !== false,
    delivery_enabled: row?.delivery_enabled !== false,
  }
}

/**
 * Reads the switches checkout enforces. A missing client, row or column (an
 * older deploy) reads as enabled, matching the column default.
 */
export async function getFulfilmentSettings(
  supabase: SupabaseClient | null
): Promise<FulfilmentSettings> {
  if (!supabase) return { ...FULFILMENT_ENABLED }

  const { data, error } = await supabase
    .from('store_settings')
    .select(FULFILMENT_COLUMNS)
    // Oldest row = the real profile; the demo row must never win.
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) return { ...FULFILMENT_ENABLED }

  return normalizeFulfilment(data as FulfilmentRow | null)
}
