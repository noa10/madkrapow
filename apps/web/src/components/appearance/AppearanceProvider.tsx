'use client'

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import {
  APPEARANCE_STORAGE_KEY, SYSTEM_DARK_QUERY,
  normalizeAppearance, resolveAppearanceTheme,
  type AppearancePreference, type AppearanceTheme,
} from '@/lib/appearance/theme'

type AppearanceContextValue = {
  preference: AppearancePreference
  theme: AppearanceTheme
  ready: boolean
  setPreference: (preference: AppearancePreference) => void
}

type AppearanceSnapshot = `${AppearancePreference}:${AppearanceTheme}`

const AppearanceContext = createContext<AppearanceContextValue | null>(null)
const APPEARANCE_CHANGED = 'madkrapow:appearance-change'

function serverSnapshot(): 'pending' {
  // Paint comes from the head script. Interactive controls must wait until
  // React consumes the browser snapshot and their handlers are attached.
  return 'pending'
}

function browserSnapshot(): AppearanceSnapshot {
  const { appearance, theme } = document.documentElement.dataset
  return `${normalizeAppearance(appearance)}:${theme === 'dark' ? 'dark' : 'light'}`
}

function subscribe(onChange: () => void) {
  window.addEventListener(APPEARANCE_CHANGED, onChange)
  return () => window.removeEventListener(APPEARANCE_CHANGED, onChange)
}

function systemQuery() {
  try { return window.matchMedia(SYSTEM_DARK_QUERY) } catch { return null }
}

function applyAppearance(
  preference: AppearancePreference,
  systemDark = preference === 'system' && Boolean(systemQuery()?.matches),
) {
  const theme = resolveAppearanceTheme(preference, systemDark)
  const root = document.documentElement
  const old = browserSnapshot()
  root.dataset.appearance = preference
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  if (old !== `${preference}:${theme}`) window.dispatchEvent(new Event(APPEARANCE_CHANGED))
}

function setPreference(preference: AppearancePreference) {
  applyAppearance(preference)
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, preference)
  } catch {
    // Privacy settings can prevent persistence, but not the current choice.
  }
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore<AppearanceSnapshot | 'pending'>(subscribe, browserSnapshot, serverSnapshot)
  const ready = snapshot !== 'pending'
  const preference = normalizeAppearance(snapshot.split(':', 1)[0])
  const theme: AppearanceTheme = snapshot.endsWith(':dark') ? 'dark' : 'light'

  useEffect(() => {
    function syncPreference(event?: StorageEvent) {
      if (event && event.key !== APPEARANCE_STORAGE_KEY && event.key !== null) return
      let choice = normalizeAppearance(document.documentElement.dataset.appearance)
      try {
        const storage = window.localStorage
        if (event?.storageArea && event.storageArea !== storage) return
        choice = normalizeAppearance(storage.getItem(APPEARANCE_STORAGE_KEY))
      } catch {
        // The current document remains usable when storage is unavailable.
      }
      applyAppearance(choice)
    }
    syncPreference()
    window.addEventListener('storage', syncPreference)
    return () => window.removeEventListener('storage', syncPreference)
  }, [])

  useEffect(() => {
    if (preference !== 'system' || document.documentElement.dataset.appearance !== 'system') return
    const media = systemQuery()
    if (!media) return

    function syncSystem(event: MediaQueryList | MediaQueryListEvent) {
      if (document.documentElement.dataset.appearance === 'system') {
        applyAppearance('system', event.matches)
      }
    }

    syncSystem(media)
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', syncSystem)
      return () => media.removeEventListener('change', syncSystem)
    }
    media.addListener?.(syncSystem)
    return () => media.removeListener?.(syncSystem)
  }, [preference])

  const value = useMemo(() => ({ preference, theme, ready, setPreference }), [preference, theme, ready])
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>
}

export function useAppearance() {
  const value = useContext(AppearanceContext)
  if (!value) throw new Error('useAppearance must be used within AppearanceProvider')
  return value
}
