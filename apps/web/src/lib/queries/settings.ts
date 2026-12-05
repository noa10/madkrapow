import { createClient } from '@supabase/supabase-js'
import { unstable_cache } from 'next/cache'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'

/**
 * Public, cookie-less client. Store settings are world-readable (the storefront
 * renders them), and avoiding cookies keeps this query usable inside
 * `unstable_cache`.
 */
function createPublicClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}

export type StoreSettings = {
  id: string
  store_name: string
  address: string | null
  phone: string | null
  operating_hours: Record<string, { open: string; close: string }> | null
  lalamove_market: string | null
  min_order_amount: number
  delivery_fee: number
  logo_url: string | null
  hero_image_url: string | null
  /** Fulfilment switches; absent on deploys before the delivery_enabled migration. */
  pickup_enabled?: boolean | null
  delivery_enabled?: boolean | null
}

async function fetchStoreSettings(): Promise<StoreSettings | null> {
  const supabase = createPublicClient()

  const { data, error } = await supabase
    .from('store_settings')
    .select('*')
    // Oldest row = the real profile; production also carries a demo row, and
    // an unordered LIMIT 1 is not stable after an UPDATE.
    .order('created_at', { ascending: true })
    .limit(1)
    .single()

  if (error) {
    console.error('Failed to fetch store settings:', error)
    return null
  }

  return data
}

export const getStoreSettings = unstable_cache(
  fetchStoreSettings,
  ['store-settings'],
  { revalidate: 60, tags: [STORE_SETTINGS_CACHE_TAG] }
)
