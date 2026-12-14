import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PosSalePanel } from '../PosSalePanel'
import { shouldDismissSale } from '../SaleSheet'

describe('Review sale', () => {
  it('provides a mobile trigger even before adding items', () => {
    expect(render()).toContain('Review sale')
  })

  it('accepts deliberate pulls and short downward flicks', () => {
    expect(shouldDismissSale(110, 800)).toBe(true)
    expect(shouldDismissSale(50, 55)).toBe(true)
    expect(shouldDismissSale(50, 500)).toBe(false)
    expect(shouldDismissSale(8, 5)).toBe(false)
    expect(shouldDismissSale(-100, 50)).toBe(false)
  })
})

const noop = () => {}

const baseProps = {
  orderType: 'take_away' as const,
  onOrderTypeChange: noop,
  tables: [],
  summaries: new Map(),
  selectedTableId: null,
  onSelectTable: noop,
  pax: 2,
  onPaxChange: noop,
  customerName: 'Walk-in',
  onCustomerNameChange: noop,
  orderNotes: '',
  onOrderNotesChange: noop,
  pendingTarget: null,
  onCollectUnpaid: noop,
  cart: [],
  onChangeQuantity: noop,
  onRemove: noop,
  onClear: noop,
  paymentMethod: 'cash' as const,
  onPaymentMethodChange: noop,
  totalCents: 0,
  submitting: false,
  onSubmit: noop,
  includeCutlery: true,
  onIncludeCutleryChange: noop,
}

function render(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(PosSalePanel, { ...baseProps, ...overrides })
  )
}

describe('PosSalePanel whole-order instructions', () => {
  it.each(['take_away', 'dine_in'])('offers editable, customer-visible order instructions for %s', (orderType) => {
    const html = render({ orderType, orderNotes: 'A & B <mild>' })
    expect(html).toContain('Special instructions for this order')
    expect(html).toContain('Printed on the receipt and kitchen docket.')
    expect(html).toContain('A &amp; B &lt;mild&gt;')
    expect(html).toMatch(/<textarea[^>]+maxLength="500"/i)
    expect(html).toContain('Clear')
  })
})

describe('PosSalePanel cutlery choice', () => {
  it('offers an include-cutlery checkbox', () => {
    const html = render()
    expect(html).toContain('Include cutlery')
    expect(html).toMatch(/type="checkbox"[^>]*checked/)
  })

  it('renders the choice unchecked when cutlery is off', () => {
    expect(render({ includeCutlery: false })).not.toMatch(
      /type="checkbox"[^>]*checked/
    )
  })
})
