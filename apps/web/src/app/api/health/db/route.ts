import { NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase/server'

/**
 * Cheap database-backed health probe for external uptime monitoring.
 *
 * The December 2026 outages were data-plane stalls: the site shell and Kong
 * kept answering while every Postgres query hung until statement timeout.
 * A static page or a bare TCP check cannot detect that, so this route makes
 * one indexed read against the smallest business table and fails fast.
 *
 * No auth: it exposes only `ok` and a latency number, never data.
 */

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const CHECK_TIMEOUT_MS = 5000

export async function GET() {
  const startedAt = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    const supabase = getServiceClient()
    const query = supabase.from('store_branding').select('id').limit(1)

    const result = await Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('database health check timed out')),
          CHECK_TIMEOUT_MS
        )
      }),
    ])

    if (result.error) throw new Error(result.error.message)

    return NextResponse.json(
      { ok: true, latencyMs: Date.now() - startedAt },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (err) {
    // The monitor needs the status code, not the internals. Keep details in
    // the server log so a real outage can still be diagnosed afterwards.
    console.error(
      '[health/db] database health check failed:',
      err instanceof Error ? err.message : err
    )
    return NextResponse.json(
      { ok: false, error: 'database unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    )
  } finally {
    if (timer) clearTimeout(timer)
  }
}
