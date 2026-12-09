import { describe, expect, it } from 'vitest'
import { formatStoreClosedDetail } from '@/components/menu/StoreClosedBanner'

describe('formatStoreClosedDetail', () => {
  it('lowercases only relative day prefixes', () => {
    expect(formatStoreClosedDetail('Today at 11:00')).toBe(
      'Opens today at 11:00. You can still browse the menu.',
    )
    expect(formatStoreClosedDetail('Tomorrow at 11:00')).toBe(
      'Opens tomorrow at 11:00. You can still browse the menu.',
    )
    expect(formatStoreClosedDetail('Friday at 11:00')).toBe(
      'Opens Friday at 11:00. You can still browse the menu.',
    )
  })

  it('explains checkout availability when the next opening is unknown', () => {
    expect(formatStoreClosedDetail(null)).toBe(
      'You can still browse the menu. Checkout will be available when we open.',
    )
  })
})
