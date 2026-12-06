import { unstable_cache } from 'next/cache'
import { createPublicClient } from '@/lib/supabase/public'
import { STORE_BRANDING_CACHE_TAG } from '@/lib/storefront/cache-tags'
import {
  NOTICE_COLUMNS,
  normalizeNotice,
  type NoticeSettings,
} from '@/lib/storefront/notice'

/**
 * The homepage notice bar.
 *
 * Read with the anon key (the table is publicly readable) and cached for a
 * minute like the rest of the storefront settings. A failure — or a deploy
 * older than the notice migration — yields a disabled bar, never a broken page.
 */
async function fetchStorefrontNotice(): Promise<NoticeSettings> {
  const supabase = createPublicClient()

  const { data, error } = await supabase
    .from('store_branding')
    .select(NOTICE_COLUMNS)
    // Oldest row is the real profile; production also carries extra rows.
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) {
    console.error('Failed to fetch notice settings:', error)
    return normalizeNotice(null)
  }

  return normalizeNotice(data)
}

export const getStorefrontNotice = unstable_cache(
  fetchStorefrontNotice,
  ['storefront-notice'],
  { revalidate: 60, tags: [STORE_BRANDING_CACHE_TAG] }
)
