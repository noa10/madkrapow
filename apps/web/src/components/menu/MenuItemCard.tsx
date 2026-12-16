'use client'

import { memo, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { Card } from '@/components/ui/card'
import type { MenuItemWithModifiers } from '@/lib/queries/menu'
import { buildItemHref } from '@/lib/item-url'
import { cn } from '@/lib/utils'
import { useCartStore } from '@/stores/cart'
import { useToastStore } from '@/stores/toast'

export interface PromoPreview {
  promoCode: string
  discountedCents: number
  originalCents: number
  savingsCents: number
  discountType: 'percentage' | 'fixed'
  scope: 'item' | 'order'
}

interface MenuItemCardProps {
  item: MenuItemWithModifiers
  promoPreview?: PromoPreview | null
  quickAddEnabled?: boolean
}

function formatPrice(priceCents: number): string {
  return `RM ${(priceCents / 100).toFixed(2)}`
}

function PlaceholderImage() {
  return (
    <div className="h-full w-full bg-muted flex items-center justify-center">
      <span className="text-muted-foreground text-xs">No image</span>
    </div>
  )
}

export const MenuItemCard = memo(function MenuItemCard({ item, promoPreview, quickAddEnabled = false }: MenuItemCardProps) {
  const [justAdded, setJustAdded] = useState(false)
  const addedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (addedTimeoutRef.current) clearTimeout(addedTimeoutRef.current)
    }
  }, [])

  const descriptionSnippet = item.description
    ? item.description.length > 80
      ? item.description.slice(0, 80) + '...'
      : item.description
    : null

  const itemHref = buildItemHref(item.slug, item.name)
  const detailActionLabel = item.has_modifiers
    ? `View details and customize ${item.name}`
    : `View details for ${item.name}`

  const showDiscount = promoPreview && promoPreview.savingsCents > 0
  const isUnavailable = !item.is_available

  // Quick-add: available, no modifiers, quickAddEnabled
  const showQuickAdd = quickAddEnabled && !item.has_modifiers && item.is_available

  const handleQuickAdd = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    useCartStore.getState().addItem({
      menu_item_id: item.id,
      selected_modifiers: [],
      special_instructions: '',
      unit_price: item.price_cents,
      quantity: 1,
    })
    useToastStore.getState().addToast({
      type: 'success',
      title: `${item.name} added to cart`,
    })
    setJustAdded(true)
    if (addedTimeoutRef.current) clearTimeout(addedTimeoutRef.current)
    addedTimeoutRef.current = setTimeout(() => setJustAdded(false), 1200)
  }

  const imageBlock = (
    <div className={cn(
      "relative h-20 w-20 sm:h-24 sm:w-24 flex-shrink-0 overflow-hidden rounded-xl",
      isUnavailable && "grayscale"
    )}>
      {item.image_url ? (
        <Image
          src={item.image_url}
          alt={item.name}
          fill
          className={cn(
            "object-cover transition-transform duration-300",
            !isUnavailable && "group-hover:scale-105"
          )}
          sizes="96px"
          draggable={false}
        />
      ) : (
        <PlaceholderImage />
      )}
      {isUnavailable && (
        <div className="absolute inset-0 bg-black/40 flex items-center justify-center [[data-theme=light]_&]:bg-black/60">
          <span className="text-white text-xs font-semibold uppercase tracking-wider">Unavailable</span>
        </div>
      )}
    </div>
  )

  const textBlock = (
    <div className="flex-1 min-w-0">
      <h3 className={cn(
        "font-heading font-semibold text-base sm:text-lg line-clamp-1",
        !isUnavailable && "group-hover:text-primary transition-colors"
      )}>
        {item.name}
      </h3>
      {descriptionSnippet && (
        <p className={cn(
          "text-sm mt-0.5 line-clamp-2",
          isUnavailable ? "text-muted-foreground/60" : "text-muted-foreground"
        )}>
          {descriptionSnippet}
        </p>
      )}
      <div className="mt-1.5 flex items-baseline gap-2">
        {showDiscount && !isUnavailable ? (
          <>
            <p className="font-extrabold tabular-nums text-herb-text">{formatPrice(promoPreview.discountedCents)}</p>
            <p className="text-sm text-muted-foreground line-through">{formatPrice(promoPreview.originalCents)}</p>
          </>
        ) : (
          <p className={cn(
            "font-extrabold tabular-nums",
            isUnavailable ? "text-muted-foreground/50" : "text-ember-text"
          )}>{formatPrice(item.price_cents)}</p>
        )}
      </div>
    </div>
  )

  const trailingBlock = (
    <div className="hidden sm:flex flex-col items-end justify-center">
      {isUnavailable ? (
        <span className="inline-flex items-center rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1 text-xs font-medium uppercase tracking-wider text-destructive">
          Unavailable
        </span>
      ) : (
        <span className={cn(
          "inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-wider transition-colors",
          item.has_modifiers
            ? "border-primary/40 text-primary group-hover:bg-primary group-hover:text-primary-foreground"
            : "border-border-2 text-muted-foreground group-hover:bg-surface-2 group-hover:text-foreground"
        )}>
          {item.has_modifiers ? 'Customize' : 'View'}
        </span>
      )}
    </div>
  )

  return (
    <Card className={cn(
      "overflow-hidden rounded-2xl border border-border bg-surface group transition-all duration-300",
      isUnavailable
        ? "opacity-60 bg-surface-2/40 cursor-not-allowed"
        : "hover:border-border-2"
    )}>
      {isUnavailable ? (
        <div
          aria-label={`${item.name} is currently unavailable`}
          className="flex items-center gap-3 sm:gap-4 p-3 sm:p-4"
        >
          {imageBlock}
          {textBlock}
          {trailingBlock}
        </div>
      ) : showQuickAdd ? (
        // Quick-add layout: Link wraps image+text, button is a sibling
        <div className="flex items-center gap-3 sm:gap-4 p-3 sm:p-4">
          <Link
            href={itemHref}
            aria-label={detailActionLabel}
            data-testid="menu-item-primary-link"
            className="flex flex-1 items-center gap-3 sm:gap-4 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {imageBlock}
            {textBlock}
          </Link>
          <div className="hidden sm:flex flex-col items-end justify-center flex-shrink-0">
            <span className="sr-only" aria-live="polite">
              {justAdded ? `${item.name} added to cart` : ''}
            </span>
            <button
              type="button"
              aria-label={`Add ${item.name} to cart`}
              onClick={handleQuickAdd}
              className={cn(
                "inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                justAdded
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground"
              )}
            >
              {justAdded ? 'Added ✓' : 'Add +'}
            </button>
          </div>
        </div>
      ) : (
        // Default: entire card is a Link (existing behavior)
        <Link
          href={itemHref}
          aria-label={detailActionLabel}
          data-testid="menu-item-primary-link"
          className="flex items-center gap-3 sm:gap-4 p-3 sm:p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {imageBlock}
          {textBlock}
          {trailingBlock}
        </Link>
      )}
    </Card>
  )
})
