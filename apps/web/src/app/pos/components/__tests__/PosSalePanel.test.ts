import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PosSalePanel } from '../PosSalePanel'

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
