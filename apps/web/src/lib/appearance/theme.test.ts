import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  APPEARANCE_BOOTSTRAP_SCRIPT,
  APPEARANCE_STORAGE_KEY,
  normalizeAppearance,
  resolveAppearanceTheme,
} from './theme'

function bootstrap(stored: string | null, osDark = false, storageBlocked = false) {
  const dataset: Record<string, string> = {}
  const toggle = vi.fn()
  const media = vi.fn(() => ({ matches: osDark }))
  const getItem = vi.fn(() => {
    if (storageBlocked) throw new Error('Storage is unavailable')
    return stored
  })
  runInNewContext(APPEARANCE_BOOTSTRAP_SCRIPT, {
    document: { documentElement: { dataset, classList: { toggle } } },
    window: { localStorage: { getItem }, matchMedia: media },
  })
  return { dataset, toggle, media, getItem }
}

describe('appearance bootstrap', () => {
  it.each([null, 'invalid', 'light'])('defaults %s to Light without consulting the OS', (stored) => {
    const { dataset, getItem, media } = bootstrap(stored, true)
    expect(dataset).toEqual({ appearance: 'light', theme: 'light' })
    expect(getItem).toHaveBeenCalledWith(APPEARANCE_STORAGE_KEY)
    expect(media).not.toHaveBeenCalled()
  })

  it('restores a saved Dark choice before hydration, regardless of OS', () => {
    const { dataset, media, toggle } = bootstrap('dark')
    expect(dataset).toEqual({ appearance: 'dark', theme: 'dark' })
    expect(toggle).toHaveBeenCalledWith('dark', true)
    expect(media).not.toHaveBeenCalled()
  })

  it.each([false, true])('resolves explicit System with OS Dark = %s', (osDark) => {
    const { dataset, media } = bootstrap('system', osDark)
    expect(dataset).toEqual({ appearance: 'system', theme: osDark ? 'dark' : 'light' })
    expect(media).toHaveBeenCalledOnce()
  })

  it('keeps a usable Light first paint when browser privacy settings block storage', () => {
    expect(bootstrap(null, true, true).dataset).toEqual({ appearance: 'light', theme: 'light' })
  })

  it.each([null, 'light', 'dark', 'system', 'invalid'])('agrees with the client resolver for %s', (stored) => {
    const preference = normalizeAppearance(stored)
    expect(bootstrap(stored, true).dataset.theme).toBe(resolveAppearanceTheme(preference, true))
  })
})
