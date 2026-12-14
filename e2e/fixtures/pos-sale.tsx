import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PosSalePanel } from '../../apps/web/src/app/pos/components/PosSalePanel'

const noop = () => {}
const cart = Array.from({ length: 24 }, (_, index) => ({
  key: String(index),
  item: {
    id: String(index), name: `Dish ${index}`, price_cents: 100, category_id: 'food',
    image_url: null, description: null, is_available: true, sort_order: index,
  },
  quantity: 1, modifiers: [], notes: '',
}))

function SaleFixture() {
  const [lines, setLines] = useState(cart)
  const [orderNotes, setOrderNotes] = useState('')
  const [submits, setSubmits] = useState(0)
  return (
    <>
      <output>{submits}</output>
      <PosSalePanel
        orderType="take_away" onOrderTypeChange={noop}
        tables={[]} summaries={new Map()} selectedTableId={null} onSelectTable={noop}
        pax={2} onPaxChange={noop} customerName="Walk-in" onCustomerNameChange={noop}
        pendingTarget={null} onCollectUnpaid={noop}
        orderNotes={orderNotes} onOrderNotesChange={setOrderNotes}
        includeCutlery onIncludeCutleryChange={noop}
        cart={lines} onRemove={noop} onClear={noop}
        onChangeQuantity={(key, delta) => setLines(previous => previous.map(line =>
          line.key === key ? { ...line, quantity: line.quantity + delta } : line
        ))}
        totalCents={lines.reduce((total, line) => total + line.quantity * 100, 0)}
        paymentMethod="cash" onPaymentMethodChange={noop}
        submitting={false} onSubmit={() => setSubmits(count => count + 1)}
      />
    </>
  )
}

createRoot(document.getElementById('root')!).render(<SaleFixture />)
