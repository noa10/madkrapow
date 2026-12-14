'use client'

import { useEffect, useState } from 'react'
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js'
import { getBrowserClient } from '@/lib/supabase/client'

const STORAGE_KEY = 'mk-pos-staff-lease'
const LEASE_MS = 12 * 60 * 60 * 1000
const ALLOWED = new Set(['admin', 'manager', 'cashier'])

export type PosLease = { id: string; role: string; expiresAt: number }

function readLease(): PosLease | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const lease = raw ? JSON.parse(raw) as PosLease : null
    return lease && typeof lease.id === 'string' && ALLOWED.has(lease.role)
      && Number.isFinite(lease.expiresAt) && lease.expiresAt > Date.now() ? lease : null
  } catch {
    return null
  }
}

function saveLease(lease: PosLease | null) {
  try {
    if (lease) localStorage.setItem(STORAGE_KEY, JSON.stringify(lease))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // An online session can still use legacy actions. Offline never unlocks
    // without the browser being able to store a matching verified lease.
  }
}

function leaseFor(user: User | null): PosLease | null {
  const role = user?.app_metadata?.role
  return user && typeof role === 'string' && ALLOWED.has(role)
    ? { id: user.id, role, expiresAt: Date.now() + LEASE_MS }
    : null
}

const initial = { lease: null as PosLease | null, networkReady: false, checking: true }
type State = typeof initial

export function usePosSession() {
  const [state, setState] = useState<State>(initial)

  useEffect(() => {
    const auth = getBrowserClient().auth
    let mounted = true
    let generation = 0
    const apply = (next: State) => { if (mounted) setState(next) }
    const currentRun = (epoch: number) => mounted && epoch === generation

    async function restoreLocalLease(epoch: number) {
      const cached = readLease()
      if (!cached) {
        if (currentRun(epoch)) apply({ lease: null, networkReady: false, checking: false })
        return
      }
      try {
        // Verify the current browser's *existing* local auth session belongs to
        // the same verified lease; this does not authorize any server write.
        const result = await Promise.race([
          auth.getSession(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
        ])
        if (!currentRun(epoch)) return
        const user = result?.data.session?.user
        const access = user?.id === cached.id && leaseFor(user) !== null ? cached : null
        apply({ lease: access, networkReady: false, checking: false })
      } catch {
        if (currentRun(epoch)) apply({ lease: null, networkReady: false, checking: false })
      }
    }

    async function verify() {
      const epoch = ++generation
      if (!navigator.onLine) return restoreLocalLease(epoch)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const response = await Promise.race([
          auth.getUser(),
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 3500) }),
        ])
        if (!currentRun(epoch)) return
        if (!response || (response.error && (
          response.error.name === 'AuthRetryableFetchError' ||
          response.error.status === undefined || response.error.status === 0 || response.error.status >= 500
        ))) return restoreLocalLease(epoch)
        const lease = leaseFor(response.data.user)
        saveLease(lease)
        apply({ lease, networkReady: Boolean(lease), checking: false })
      } catch {
        if (currentRun(epoch)) return restoreLocalLease(epoch)
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }

    const onOffline = () => {
      generation++
      const cached = readLease()
      if (mounted) setState((previous) => ({
        lease: previous.lease?.id === cached?.id ? cached : null,
        networkReady: false,
        checking: false,
      }))
    }
    const onOnline = () => { void verify() }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return
      const before = (() => { try { return event.oldValue ? JSON.parse(event.oldValue).id : null } catch { return null } })()
      const next = readLease()
      if (before && before !== next?.id) {
        generation++
        apply({ lease: null, networkReady: false, checking: Boolean(next && navigator.onLine) })
        if (next && navigator.onLine) void verify()
      }
    }
    const { data: { subscription } } = auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (event === 'SIGNED_OUT' || (event === 'USER_UPDATED' && !leaseFor(session?.user ?? null))) {
        generation++
        saveLease(null)
        apply({ lease: null, networkReady: false, checking: false })
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        const existing = readLease()
        if (existing && existing.id !== session?.user.id) {
          generation++
          saveLease(null)
          apply({ lease: null, networkReady: false, checking: true })
          setTimeout(() => { if (mounted) void verify() }, 0)
        }
      }
    })

    void verify()
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('storage', onStorage)
    // A network can be associated with Wi-Fi yet have no internet. Retry
    // periodically so both the POS indicator and synchronizer recover.
    const pulse = setInterval(() => { if (navigator.onLine) void verify() }, 20_000)
    const expiry = setInterval(() => {
      if (!mounted) return
      setState((previous) => previous.lease && previous.lease.expiresAt <= Date.now()
        ? { lease: null, networkReady: false, checking: false } : previous)
    }, 15_000)
    return () => {
      mounted = false
      subscription.unsubscribe()
      clearInterval(pulse)
      clearInterval(expiry)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return state
}
