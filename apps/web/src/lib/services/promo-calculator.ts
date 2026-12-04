import type { Database } from '@madkrapow/shared-types'

type PromoCode = Database['public']['Tables']['promo_codes']['Row']

/**
 * Compute per-item discount for any promo type.
 * Used for menu-level price slash display.
 */
export function computePerItemDiscount(
  promo: Pick<PromoCode, 'discount_type' | 'discount_value' | 'max_discount_cents'>,
  originalPriceCents: number,
): number {
  if (promo.discount_type === 'percentage') {
    const discount = Math.round((originalPriceCents * promo.discount_value) / 100)
    const maxCap = promo.max_discount_cents ?? originalPriceCents
    return Math.min(discount, maxCap, originalPriceCents)
  }
  if (promo.discount_type === 'fixed') {
    return Math.min(promo.discount_value, originalPriceCents)
  }
  return 0
}
