import { Suspense } from 'react'
import {
  getCategories,
  getModifierGroupsByItem,
  type CategoryWithMenuItems,
  type ModifierGroupsByMenuItem,
} from '@/lib/queries/menu'
import { ClientPageShell } from '@/components/layout/ClientPageShell'
import { getStoreSettings, type StoreSettings } from '@/lib/queries/settings'
import type { OperatingHours } from '@/lib/utils/operating-hours'
import { getStorefrontNotice } from '@/lib/queries/branding'
import { getGrabReviewSummary } from '@/lib/queries/reviews'
import { GrabReviewsSection } from '@/components/home/GrabReviewsSection'
import { HeroView } from '@/components/home/HeroView'
import { MenuCatalogView } from '@/components/menu/MenuCatalogView'
import { StoreClosedBanner } from '@/components/menu/StoreClosedBanner'
import { MenuListView } from '@/components/menu/MenuListView'
import { HowToOrderSection } from '@/components/home/HowToOrderSection'
import { HowItWorksSection } from '@/components/home/HowItWorksSection'

const RICH_MENU_ENABLED = process.env.NEXT_PUBLIC_RICH_MENU_V2 !== '0'

async function getMenuData(): Promise<CategoryWithMenuItems[]> {
  try {
    return await getCategories()
  } catch (error) {
    console.error('Failed to fetch menu:', error)
    return []
  }
}

async function getModifiersData(): Promise<ModifierGroupsByMenuItem | null> {
  if (!RICH_MENU_ENABLED) return {}
  try {
    return await getModifierGroupsByItem()
  } catch (error) {
    console.error('Failed to fetch menu modifiers:', error)
    // `null` (not `{}`): the catalog must not treat failed modifier data as
    // "item has no options", which would bypass required-option validation.
    // Items that need modifiers fall back to their item page instead.
    return null
  }
}

async function getStorefrontSettings(): Promise<StoreSettings | null> {
  try {
    return await getStoreSettings()
  } catch (error) {
    console.error('Failed to fetch store settings:', error)
    return null
  }
}

/**
 * The storefront is the single ordering surface (original one-page design):
 * hero → menu (search / categories / dishes) → how to order → how it works.
 * The `/menu` route redirects here for old links and QR codes.
 */
export default async function Home() {
  const [categories, modifierGroupsByItem, storeSettings, notice, reviewSummary] =
    await Promise.all([
      getMenuData(),
      getModifiersData(),
      getStorefrontSettings(),
      getStorefrontNotice(),
      getGrabReviewSummary(),
    ])

  // Absent column (older deploy) reads as enabled, matching the DB default.
  const deliveryEnabled = storeSettings?.delivery_enabled !== false
  const pickupEnabled = storeSettings?.pickup_enabled !== false

  return (
    <ClientPageShell notice={notice}>
      <HeroView deliveryEnabled={deliveryEnabled} pickupEnabled={pickupEnabled} />
      {/* Renders nothing while the store is open; re-checks every minute so a
          page left open across closing time still blocks ordering. */}
      <StoreClosedBanner
        operatingHours={
          (storeSettings?.operating_hours ?? null) as OperatingHours | null
        }
      />
      {/* A Suspense boundary keeps any search-param-driven client state in
          the menu from deopting the whole storefront to client rendering. */}
      <Suspense fallback={<div className="min-h-screen" aria-hidden />}>
        {RICH_MENU_ENABLED ? (
          <MenuCatalogView categories={categories} modifierGroupsByItem={modifierGroupsByItem} />
        ) : (
          <div id="menu" className="scroll-mt-[var(--topbar-h)]">
            <MenuListView categories={categories} />
          </div>
        )}
      </Suspense>
      <GrabReviewsSection summary={reviewSummary} />
      <HowToOrderSection deliveryEnabled={deliveryEnabled} pickupEnabled={pickupEnabled} />
      <HowItWorksSection />
    </ClientPageShell>
  )
}
