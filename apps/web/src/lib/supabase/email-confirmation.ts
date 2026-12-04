import type { SupabaseClient, User } from '@supabase/supabase-js'

/**
 * Authoritative email-confirmation check for routes that gate on it.
 *
 * Locally verified access tokens only expose standard JWT claims, which do not
 * include email_confirmed_at. When the user object lacks the timestamp, ask the
 * Auth admin API — the same source the old getUser() round trip used — so the
 * gate stays authoritative without giving up local verification elsewhere.
 *
 * Fails closed: a lookup error or exception counts as unconfirmed.
 */
export async function isEmailConfirmed(
  supabase: Pick<SupabaseClient, 'auth'>,
  user: Pick<User, 'id' | 'email_confirmed_at'>,
): Promise<boolean> {
  if (user.email_confirmed_at) return true

  try {
    const { data, error } = await supabase.auth.admin.getUserById(user.id)
    if (error || !data.user) return false
    return Boolean(data.user.email_confirmed_at)
  } catch {
    return false
  }
}
