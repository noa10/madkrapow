'use client'

import { useEffect } from 'react'
import { Truck, Store } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCheckoutStore } from '@/stores/checkout'

interface DeliveryTypeSelectorProps {
  pickupEnabled?: boolean
  deliveryEnabled?: boolean
}

export function DeliveryTypeSelector({
  pickupEnabled = true,
  deliveryEnabled = true,
}: DeliveryTypeSelectorProps) {
  const deliveryType = useCheckoutStore((state) => state.delivery_type)
  const setDeliveryType = useCheckoutStore((state) => state.setDeliveryType)

  // The store persists delivery_type in localStorage. When the server turns a
  // method off, a returning customer could still have it selected, so pin the
  // choice to the only available method before they reach payment.
  useEffect(() => {
    if (!deliveryEnabled && pickupEnabled && deliveryType !== 'self_pickup') {
      setDeliveryType('self_pickup')
    }
    if (!pickupEnabled && deliveryEnabled && deliveryType !== 'delivery') {
      setDeliveryType('delivery')
    }
  }, [deliveryEnabled, pickupEnabled, deliveryType, setDeliveryType])

  if (!pickupEnabled && !deliveryEnabled) {
    return (
      <div>
        <h2 className="text-lg font-semibold mb-3">How do you want it?</h2>
        <p className="text-sm text-feedback-danger dark:text-red-500">
          Ordering is paused right now. Please check back shortly.
        </p>
      </div>
    )
  }

  if (!pickupEnabled) {
    return (
      <div>
        <h2 className="text-lg font-semibold mb-3">How do you want it?</h2>
        <div className="grid grid-cols-1 gap-3">
          <Button
            variant="default"
            className="h-auto py-4 flex-col gap-2"
            onClick={() => setDeliveryType('delivery')}
          >
            <Truck className="h-5 w-5" />
            <span className="text-sm font-medium">Delivery</span>
          </Button>
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          Pickup is not available right now. We&apos;ll deliver your order.
        </p>
      </div>
    )
  }

  if (!deliveryEnabled) {
    return (
      <div>
        <h2 className="text-lg font-semibold mb-3">How do you want it?</h2>
        <div className="grid grid-cols-1 gap-3">
          <Button
            variant="default"
            className="h-auto py-4 flex-col gap-2"
            onClick={() => setDeliveryType('self_pickup')}
          >
            <Store className="h-5 w-5" />
            <span className="text-sm font-medium">Pickup</span>
          </Button>
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          Delivery is unavailable right now. Pick up your order at our store — no delivery fee.
        </p>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-lg font-semibold mb-3">How do you want it?</h2>
      <div className="grid grid-cols-2 gap-3">
        <Button
          variant={deliveryType === 'delivery' ? 'default' : 'outline'}
          aria-pressed={deliveryType === 'delivery'}
          className="h-auto py-4 flex-col gap-2"
          onClick={() => setDeliveryType('delivery')}
        >
          <Truck className="h-5 w-5" />
          <span className="text-sm font-medium">Delivery</span>
        </Button>
        <Button
          variant={deliveryType === 'self_pickup' ? 'default' : 'outline'}
          aria-pressed={deliveryType === 'self_pickup'}
          className="h-auto py-4 flex-col gap-2"
          onClick={() => setDeliveryType('self_pickup')}
        >
          <Store className="h-5 w-5" />
          <span className="text-sm font-medium">Pickup</span>
        </Button>
      </div>
      {deliveryType === 'self_pickup' && (
        <p className="text-sm text-muted-foreground mt-2">
          Pick up your order at our store. No delivery fee.
        </p>
      )}
    </div>
  )
}
