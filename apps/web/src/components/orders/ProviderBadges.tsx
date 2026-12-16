import { Banknote, Bike, CreditCard, Hourglass, Landmark, Store, Truck, UtensilsCrossed, Wallet } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  getDeliveryBadge,
  getPaymentBadge,
  type DeliveryProvider,
  type PaymentProvider,
  type ProviderSourceFields,
} from "@/lib/orders/providers"

const PAYMENT_STYLE: Record<PaymentProvider, { className: string; Icon: typeof CreditCard }> = {
  stripe: {
    className: "bg-violet-50 text-violet-800 border-violet-200 dark:bg-violet-500/15 dark:text-violet-400 dark:border-violet-500/30",
    Icon: CreditCard,
  },
  billplz: {
    className: "bg-feedback-info-soft text-feedback-info border-feedback-info-border dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30",
    Icon: Landmark,
  },
  cash: {
    className: "bg-feedback-success-soft text-feedback-success border-feedback-success-border dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30",
    Icon: Banknote,
  },
  qr_pay: {
    className: "bg-feedback-success-soft text-feedback-success border-feedback-success-border dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30",
    Icon: Banknote,
  },
  grabfood: {
    className: "bg-green-50 text-green-800 border-green-200 dark:bg-green-500/15 dark:text-green-400 dark:border-green-500/30",
    Icon: Wallet,
  },
  foodpanda: {
    className: "bg-pink-50 text-pink-800 border-pink-200 dark:bg-pink-500/15 dark:text-pink-400 dark:border-pink-500/30",
    Icon: Wallet,
  },
  shopeefood: {
    className: "bg-orange-50 text-orange-900 border-orange-200 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30",
    Icon: Wallet,
  },
  pending: {
    className: "bg-feedback-warning-soft text-feedback-warning border-feedback-warning-border dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30",
    Icon: Hourglass,
  },
}

const DELIVERY_STYLE: Record<DeliveryProvider, { className: string; Icon: typeof Truck }> = {
  lalamove: {
    className: "bg-orange-50 text-orange-900 border-orange-200 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30",
    Icon: Truck,
  },
  self_pickup: {
    className: "bg-feedback-info-soft text-feedback-info border-feedback-info-border dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30",
    Icon: Store,
  },
  dine_in: {
    className: "bg-feedback-warning-soft text-feedback-warning border-feedback-warning-border dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30",
    Icon: UtensilsCrossed,
  },
  in_house: {
    className: "bg-teal-50 text-teal-900 border-teal-200 dark:bg-teal-500/15 dark:text-teal-400 dark:border-teal-500/30",
    Icon: Bike,
  },
  platform: {
    className: "bg-violet-50 text-violet-800 border-violet-200 dark:bg-violet-500/15 dark:text-violet-400 dark:border-violet-500/30",
    Icon: Bike,
  },
  pending: {
    className: "bg-muted text-muted-foreground border-border dark:bg-slate-500/15 dark:text-slate-400 dark:border-slate-500/30",
    Icon: Hourglass,
  },
}

export type ProviderBadgeSize = "xs" | "sm" | "md"

const SIZE_CLASS: Record<ProviderBadgeSize, string> = {
  xs: "text-[10px] h-4 px-1.5 gap-0.5 [&_svg]:h-2.5 [&_svg]:w-2.5",
  sm: "text-[11px] h-5 px-2 gap-1 [&_svg]:h-3 [&_svg]:w-3",
  md: "text-xs h-6 px-2.5 gap-1.5 [&_svg]:h-3.5 [&_svg]:w-3.5",
}

interface ProviderBadgesProps {
  order: ProviderSourceFields
  size?: ProviderBadgeSize
  className?: string
  showLabels?: boolean
}

export function ProviderBadges({
  order,
  size = "sm",
  className,
  showLabels = true,
}: ProviderBadgesProps) {
  const payment = getPaymentBadge(order)
  const delivery = getDeliveryBadge(order)
  const paymentStyle = PAYMENT_STYLE[payment.provider]
  const deliveryStyle = DELIVERY_STYLE[delivery.provider]
  const sizeClass = SIZE_CLASS[size]

  return (
    <div className={cn("flex items-center gap-1 flex-wrap", className)}>
      <span
        className={cn(
          "inline-flex items-center rounded-full border font-medium tabular-nums shrink-0",
          sizeClass,
          paymentStyle.className,
        )}
        title={`Payment: ${payment.label}`}
        aria-label={`Payment provider: ${payment.label}`}
      >
        <paymentStyle.Icon aria-hidden />
        {showLabels && payment.label}
      </span>
      <span
        className={cn(
          "inline-flex items-center rounded-full border font-medium tabular-nums shrink-0",
          sizeClass,
          deliveryStyle.className,
        )}
        title={`Delivery: ${delivery.label}`}
        aria-label={`Delivery provider: ${delivery.label}`}
      >
        <deliveryStyle.Icon aria-hidden />
        {showLabels && delivery.label}
      </span>
    </div>
  )
}
