import { describe, expect, it } from 'vitest'
import { computePerItemDiscount } from '../promo-calculator'

describe('computePerItemDiscount', () => {
  it('rounds percentages exactly as the database claim does', () => {
    // 35% of 650 is 227.5. Multiplying before dividing rounds to 228, which is
    // what the SQL numeric calculation returns; dividing first produces
    // 227.499... and would drift from claim_order_promos.
    expect(
      computePerItemDiscount(
        { discount_type: 'percentage', discount_value: 35, max_discount_cents: null },
        650,
      ),
    ).toBe(228)
  })

  it('caps a percentage discount at max_discount_cents and the original price', () => {
    expect(
      computePerItemDiscount(
        { discount_type: 'percentage', discount_value: 50, max_discount_cents: 200 },
        1000,
      ),
    ).toBe(200)
    expect(
      computePerItemDiscount(
        { discount_type: 'percentage', discount_value: 150, max_discount_cents: null },
        1000,
      ),
    ).toBe(1000)
  })

  it('caps a fixed discount at the original price', () => {
    expect(
      computePerItemDiscount(
        { discount_type: 'fixed', discount_value: 300, max_discount_cents: null },
        250,
      ),
    ).toBe(250)
  })

  it('returns zero for unsupported discount types', () => {
    expect(
      computePerItemDiscount(
        { discount_type: 'bogo', discount_value: 100, max_discount_cents: null },
        1000,
      ),
    ).toBe(0)
  })
})
