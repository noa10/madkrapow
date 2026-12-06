import { createClient } from '@supabase/supabase-js'

/**
 * Public, cookie-less Supabase client.
 *
 * Storefront reads render for anonymous visitors, so they use the anon key and
 * must not touch cookies — that keeps them usable inside `unstable_cache`.
 */
export function createPublicClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}
