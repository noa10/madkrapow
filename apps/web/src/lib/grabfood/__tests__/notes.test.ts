import { describe, expect, it } from 'vitest'
import { visibleGrabOrderNote } from '../notes'

const LONG_ORDER_ID = '1712345678901234567'
const REF = 'GrabFood GF-611 (' + LONG_ORDER_ID + ')'

describe('visibleGrabOrderNote', () => {
  it('hides the synthetic order reference we generate for Grab orders', () => {
    expect(visibleGrabOrderNote(REF)).toBeNull()
    expect(visibleGrabOrderNote('GrabFood order ' + LONG_ORDER_ID)).toBeNull()
  })

  it('hides the scheduled slot appended to the synthetic reference', () => {
    expect(
      visibleGrabOrderNote(REF + ' · scheduled 2026-12-12T19:00:00+08:00')
    ).toBeNull()
  })

  it('keeps a genuine remark appended after the synthetic reference', () => {
    expect(visibleGrabOrderNote(REF + ' | No onions')).toBe('No onions')
    expect(visibleGrabOrderNote(REF + ' · extra spicy')).toBe('extra spicy')
    expect(
      visibleGrabOrderNote(
        REF + ' · scheduled 2026-12-12T19:00:00+08:00 · extra spicy'
      )
    ).toBe('extra spicy')
  })

  it('keeps notes that are not the generated reference', () => {
    expect(visibleGrabOrderNote('GrabFood order no onions')).toBe('GrabFood order no onions')
    expect(visibleGrabOrderNote('No cutlery please')).toBe('No cutlery please')
    expect(visibleGrabOrderNote('  Less oil  ')).toBe('Less oil')
  })

  it('returns null for empty notes', () => {
    expect(visibleGrabOrderNote(null)).toBeNull()
    expect(visibleGrabOrderNote('   ')).toBeNull()
  })
})
