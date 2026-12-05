import { describe, expect, it } from 'vitest'
import { DEFAULT_GRABFOOD_URL, resolveGrabFoodUrl } from '@/lib/storefront/links'

describe('resolveGrabFoodUrl', () => {
  it('uses the configured https URL', () => {
    expect(resolveGrabFoodUrl('https://r.grab.com/o/iIVba6Nf')).toBe('https://r.grab.com/o/iIVba6Nf')
  })

  it('trims surrounding whitespace', () => {
    expect(resolveGrabFoodUrl('  https://r.grab.com/o/abc  ')).toBe('https://r.grab.com/o/abc')
  })

  it('falls back to the store link when unset', () => {
    expect(resolveGrabFoodUrl(undefined)).toBe(DEFAULT_GRABFOOD_URL)
    expect(resolveGrabFoodUrl(null)).toBe(DEFAULT_GRABFOOD_URL)
    expect(resolveGrabFoodUrl('')).toBe(DEFAULT_GRABFOOD_URL)
    expect(resolveGrabFoodUrl('   ')).toBe(DEFAULT_GRABFOOD_URL)
  })

  it('treats the "#" placeholder as unset', () => {
    expect(resolveGrabFoodUrl('#')).toBe(DEFAULT_GRABFOOD_URL)
  })

  it('rejects non-http values', () => {
    expect(resolveGrabFoodUrl('r.grab.com/o/abc')).toBe(DEFAULT_GRABFOOD_URL)
    expect(resolveGrabFoodUrl('javascript:alert(1)')).toBe(DEFAULT_GRABFOOD_URL)
  })

  it('rejects an http URL without a host', () => {
    expect(resolveGrabFoodUrl('https://')).toBe(DEFAULT_GRABFOOD_URL)
  })

  it('points at the Mad Krapow TTDI Jaya store', () => {
    expect(DEFAULT_GRABFOOD_URL).toContain('mad-krapow-ttdi-jaya')
  })
})
