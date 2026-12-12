import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import Stripe from 'stripe'
import { z } from 'zod'
import { env } from '@/lib/validators/env'
import { STRIPE_API_VERSION } from '@/lib/stripe/api-version'
import { STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES } from '@/lib/stripe/payment-methods'
import { ensureFreshStoreHours } from '@/lib/grabfood/store-hours-sync'
import { STORE_SETTINGS_CACHE_TAG } from '@/lib/storefront/cache-tags'
import {
  createBill,
  getBillplzConfigIssue,
  normalizeBillplzMobile,
} from '@/lib/billplz/client'
import { getStripeConfigIssue } from '@/lib/stripe/config'
import { moneyStringToCents } from '@/lib/lalamove/quote'
import { validateModifierSelections } from '@/lib/menu/checkout-modifiers'
import { MAX_ITEM_QUANTITY } from '@/lib/menu/quantity'
import { getAuthenticatedUser } from '@/lib/supabase/server'
import { isEmailConfirmed } from '@/lib/supabase/email-confirmation'
import {
  dayWindows,
  formatNextOpenTime,
  formatTodayHours,
  getStoreStatus,
  getStoreTime,
  isOpenAtMinutes,
  isValidDayHours,
  type OperatingHours,
} from '@/lib/utils/operating-hours'

export const runtime = 'nodejs'

const CheckoutItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  quantity: z.number().positive().int().max(MAX_ITEM_QUANTITY),
  image: z.string().optional(),
  modifiers: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    price_delta_cents: z.number().int(),
  })).default([]),
})

const PromoCodeEntrySchema = z.object({
  code: z.string().min(1),
  scope: z.enum(['order', 'delivery']),
})

const CheckoutRequestSchema = z.object({
  items: z.array(CheckoutItemSchema).min(1),
  deliveryAddress: z.object({
    fullName: z.string().optional(),
    phone: z.string().optional(),
    address: z.string().optional(),
    address_line1: z.string().optional(),
    address_line2: z.string().optional(),
    postalCode: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  }),
  deliveryFee: z.number().int().min(0), // cents
  deliveryType: z.enum(['delivery', 'self_pickup']).default('delivery'),
  fulfillmentType: z.enum(['asap', 'scheduled']).default('asap'),
  scheduledFor: z.string().datetime().optional(),
  // v3 shipping fields (optional for backward compatibility)
  quotationId: z.string().optional(),
  serviceType: z.string().optional(),
  stopIds: z.object({
    pickup: z.string(),
    dropoff: z.string(),
  }).optional(),
  priceBreakdown: z.object({
    base: z.string(),
    total: z.string(),
    currency: z.string(),
    extraMileage: z.string().optional(),
    surcharge: z.string().optional(),
  }).optional(),
  // Promo codes — array of { code, scope } for stacking
  promoCodes: z.array(PromoCodeEntrySchema).default([]),
  includeCutlery: z.boolean().default(true),
  // Default keeps existing clients (mobile) on Stripe without a payload change.
  paymentMethod: z.enum(['stripe', 'billplz']).default('stripe'),
}).superRefine((data, ctx) => {
  if (data.deliveryType === 'delivery') {
    const addr = data.deliveryAddress;
    if (!addr.fullName?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'fullName'], message: 'Name is required for delivery' });
    }
    if (!addr.phone?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'phone'], message: 'Phone is required for delivery' });
    }
    if (!addr.address?.trim() && !addr.address_line1?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'address'], message: 'Address is required for delivery' });
    }
    if (!addr.postalCode?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'postalCode'], message: 'Postal code is required for delivery' });
    }
    if (!addr.city?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'city'], message: 'City is required for delivery' });
    }
    if (!addr.state?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress', 'state'], message: 'State is required for delivery' });
    }
  }
})

interface CheckoutSessionResponse {
  success: true
  checkoutUrl: string
  sessionId: string
  provider: 'stripe' | 'billplz'
}

interface CheckoutError {
  success: false
  error: string
  code?: string
}

type PromoClaimError = { code?: string | null; message?: string | null } | null

type CheckoutResult = CheckoutSessionResponse | CheckoutError

function generateOrderNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase()
  const random = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `MK${timestamp}${random}`
}

export async function POST(req: NextRequest): Promise<NextResponse<CheckoutResult>> {
  try {
    // Use dual auth (cookie for web, Bearer token for mobile)
    const { user, supabase } = await getAuthenticatedUser(req)

    if (!user || !supabase) {
      console.warn('[API] Checkout unauthorized: No user found')
      return NextResponse.json(
        { success: false, error: 'Please sign in to checkout', code: 'UNAUTHORIZED' },
        { status: 401 }
      )
    }

    if (!(await isEmailConfirmed(supabase, user))) {
      console.warn('[API] Checkout blocked: Email not verified for user', user.id)
      return NextResponse.json(
        { success: false, error: 'Please verify your email address to continue with checkout', code: 'EMAIL_NOT_VERIFIED' },
        { status: 403 }
      )
    }

    let body
    try {
      body = await req.json()
    } catch (e) {
      console.error('[API] Failed to parse request JSON:', e)
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request', code: 'INVALID_JSON' },
        { status: 400 }
      )
    }

    const parsed = CheckoutRequestSchema.safeParse(body)

    if (!parsed.success) {
      console.error('[API] Validation failed:', parsed.error.format())
      return NextResponse.json(
        { 
          success: false, 
          error: 'Invalid request: ' + parsed.error.issues.map(i => i.path.join('.') + ' ' + i.message).join(', '), 
          code: 'INVALID_REQUEST' 
        },
        { status: 400 }
      )
    }

    const { items, deliveryAddress, deliveryFee, deliveryType, fulfillmentType, scheduledFor, quotationId, serviceType, stopIds, priceBreakdown, promoCodes, paymentMethod } = parsed.data

    // Fail before creating an order when the selected gateway cannot be used.
    // The methods endpoint hides an unavailable method, but the API is the trust
    // boundary and must enforce the same availability rules too.
    if (paymentMethod === 'billplz') {
      const billplzIssue = getBillplzConfigIssue()
      if (billplzIssue) {
        console.warn('[API] Billplz unavailable:', billplzIssue)
        return NextResponse.json(
          {
            success: false,
            error: 'Online banking is not available right now. Please choose another payment method.',
            code: 'BILLPLZ_NOT_CONFIGURED',
          },
          { status: 503 }
        )
      }
    }

    if (paymentMethod === 'stripe') {
      const stripeIssue = getStripeConfigIssue()
      if (stripeIssue) {
        console.warn('[API] Stripe unavailable:', stripeIssue)
        return NextResponse.json(
          {
            success: false,
            error: 'Stripe payment is not available right now. Please choose another payment method.',
            code: 'STRIPE_NOT_CONFIGURED',
          },
          { status: 503 }
        )
      }
    }

    // Billplz requires an email or a mobile number on the bill. The web app
    // always has an email, but keep the guard for bearer-token/mobile clients.
    const billplzEmail = user.email || undefined
    const billplzMobile = normalizeBillplzMobile(deliveryAddress.phone)

    if (paymentMethod === 'billplz' && !billplzEmail && !billplzMobile) {
      return NextResponse.json(
        {
          success: false,
          error: 'A verified email or phone number is required for online banking',
          code: 'BILLPLZ_CONTACT_REQUIRED',
        },
        { status: 400 }
      )
    }

    // Self-pickup cannot have delivery fee. Delivery fee is re-derived from
    // server-issued Lalamove quote metadata when available instead of trusting
    // the client-submitted fee.
    const effectiveDeliveryFee = deliveryType === 'self_pickup'
      ? 0
      : priceBreakdown
        ? moneyStringToCents(priceBreakdown.total)
        : deliveryFee

    // Defense-in-depth: a delivery order must arrive with a valid Lalamove quote
    // (priceBreakdown + quotationId). Reject zero / missing fees so a client bug
    // can't slip a free-delivery order past the server.
    if (deliveryType === 'delivery') {
      if (!priceBreakdown || !quotationId || effectiveDeliveryFee <= 0) {
        return NextResponse.json(
          {
            success: false,
            error: 'Delivery quote is required before checkout. Please wait for the delivery fee to finish calculating.',
            code: 'DELIVERY_QUOTE_REQUIRED',
          },
          { status: 400 }
        )
      }
    }

    // ── Validate all prices from database (never trust client) ─────
    const menuItemIds = items.map(i => i.id)
    const modifierIds = items.flatMap(i => i.modifiers.map(m => m.id))

    const [menuResult, modifiersResult] = await Promise.all([
      supabase
        .from('menu_items')
        .select('id, name, price_cents, image_url, is_available')
        .in('id', menuItemIds),
      modifierIds.length > 0
        ? supabase
            .from('modifiers')
            .select('id, name, price_delta_cents, modifier_group_id, is_available')
            .in('id', modifierIds)
        : Promise.resolve({ data: [], error: null }),
    ])

    const { data: dbItems, error: dbError } = menuResult
    const { data: dbModifiers, error: dbModifiersError } = modifiersResult

    if (dbError || !dbItems) {
      console.error('[API] Failed to fetch menu items:', dbError)
      return NextResponse.json(
        { success: false, error: 'Unable to validate prices', code: 'PRICE_VALIDATION_FAILED' },
        { status: 500 }
      )
    }

    if (dbModifiersError) {
      console.error('[API] Failed to fetch modifiers:', dbModifiersError)
      return NextResponse.json(
        { success: false, error: 'Unable to validate prices', code: 'PRICE_VALIDATION_FAILED' },
        { status: 500 }
      )
    }

    // Reject if any cart item or modifier is currently unavailable
    const unavailableItems = dbItems.filter(d => !d.is_available)
    if (unavailableItems.length > 0) {
      return NextResponse.json(
        { success: false, error: `${unavailableItems[0].name} is no longer available`, code: 'ITEM_UNAVAILABLE' },
        { status: 400 }
      )
    }

    const unavailableModifiers = (dbModifiers ?? []).filter(d => !d.is_available)
    if (unavailableModifiers.length > 0) {
      return NextResponse.json(
        { success: false, error: `${unavailableModifiers[0].name} is no longer available`, code: 'MODIFIER_UNAVAILABLE' },
        { status: 400 }
      )
    }

    // ── Validate modifier selections ───────────────────────────────
    // Required-ness comes from the per-item link (`is_required`) OR the
    // group minimum (`min_selections`) — the same shared helper the
    // storefront uses, so client and server can never disagree. This is the
    // trust boundary, so membership, duplicates and maximums are enforced
    // here too, not just in the UI.
    const { data: attachedJunctions, error: junctionsError } = await supabase
      .from('menu_item_modifier_groups')
      .select('menu_item_id, modifier_group_id, is_required')
      .in('menu_item_id', menuItemIds)

    if (junctionsError) {
      console.error('[API] Failed to fetch item modifier groups:', junctionsError)
      return NextResponse.json(
        { success: false, error: 'Unable to validate item options', code: 'MODIFIER_VALIDATION_FAILED' },
        { status: 500 }
      )
    }

    const attachedGroupIds = [...new Set((attachedJunctions ?? []).map(j => j.modifier_group_id))]
    const { data: attachedGroups, error: attachedGroupsError } = attachedGroupIds.length > 0
      ? await supabase
        .from('modifier_groups')
        .select('id, name, min_selections, max_selections')
        .in('id', attachedGroupIds)
      : { data: [], error: null }

    if (attachedGroupsError) {
      console.error('[API] Failed to fetch modifier groups:', attachedGroupsError)
      return NextResponse.json(
        { success: false, error: 'Unable to validate item options', code: 'MODIFIER_VALIDATION_FAILED' },
        { status: 500 }
      )
    }

    const junctions = attachedJunctions ?? []
    const groupsById = new Map((attachedGroups ?? []).map(g => [g.id, g]))
    const modifiersById = new Map((dbModifiers ?? []).map(m => [m.id, m]))

    for (const item of items) {
      const itemGroups = junctions
        .filter(j => j.menu_item_id === item.id)
        .flatMap(j => {
          const group = groupsById.get(j.modifier_group_id)
          return group ? [{ ...group, is_required: j.is_required }] : []
        })

      const dbItem = dbItems.find(d => d.id === item.id)
      const selectionError = validateModifierSelections({
        itemName: dbItem?.name ?? 'This item',
        groups: itemGroups,
        selectedModifierIds: item.modifiers.map(m => m.id),
        modifiersById,
      })

      if (selectionError) {
        return NextResponse.json(
          { success: false, error: selectionError.message, code: selectionError.code },
          { status: 400 }
        )
      }
    }

    // Calculate subtotal from DB prices (server-truth) — includes modifier price deltas
    let subtotalCents = 0
    const validatedItems = items.map(item => {
      const dbItem = dbItems.find(d => d.id === item.id)
      if (!dbItem) {
        throw new Error(`Menu item not found: ${item.id}`)
      }

      // Validate each modifier against DB (security: use DB prices, not client prices)
      let modifierTotalCents = 0
      const validatedModifiers = item.modifiers.map(mod => {
        const dbMod = dbModifiers?.find(d => d.id === mod.id)
        if (!dbMod) {
          throw new Error(`Modifier not found: ${mod.id}`)
        }
        modifierTotalCents += dbMod.price_delta_cents
        return { id: dbMod.id, name: dbMod.name, price_delta_cents: dbMod.price_delta_cents }
      })

      const unitPriceCents = dbItem.price_cents + modifierTotalCents
      const lineTotal = unitPriceCents * item.quantity
      subtotalCents += lineTotal
      return {
        ...item,
        dbPriceCents: dbItem.price_cents,
        modifierTotalCents,
        unitPriceCents,
        lineTotalCents: lineTotal,
        dbName: dbItem.name,
        dbImageUrl: dbItem.image_url,
        validatedModifiers,
      }
    })

    // ── Refresh the working hours from Grab when the mirror is stale ──
    // Grab owns these hours and the scheduled sync runs only a few times a day,
    // so check at the moment of ordering. Bounded and fail-open: a Grab outage
    // must never block a customer, and checkout then uses the hours last synced.
    const freshHours = await ensureFreshStoreHours(supabase)
    if (freshHours.changed) revalidateTag(STORE_SETTINGS_CACHE_TAG, { expire: 0 })

    // ── Fetch store settings for scheduling validation ─────────────
    const { data: storeSettings } = await supabase
      .from('store_settings')
      .select('kitchen_lead_minutes, pickup_enabled, delivery_enabled, operating_hours, cutlery_enabled, cutlery_default')
      // Oldest row = the real profile; production also carries a demo row and
      // an unordered LIMIT 1 is not stable after an UPDATE.
      .order('created_at', { ascending: true })
      .limit(1)
      .single()

    const kitchenLeadMinutes = storeSettings?.kitchen_lead_minutes ?? 20

    const effectiveIncludeCutlery = storeSettings?.cutlery_enabled
      ? (parsed.data.includeCutlery ?? storeSettings?.cutlery_default ?? true)
      : (storeSettings?.cutlery_default ?? true)

    // Validate delivery availability (storefront kill switch). A missing
    // column on an older deploy reads as enabled, matching the DB default.
    if (deliveryType === 'delivery' && storeSettings?.delivery_enabled === false) {
      return NextResponse.json(
        { success: false, error: 'Delivery is not currently available', code: 'DELIVERY_DISABLED' },
        { status: 400 }
      )
    }

    // Validate self-pickup availability. A missing column on an older deploy
    // reads as enabled, matching the DB default (fail open, like delivery).
    if (deliveryType === 'self_pickup' && storeSettings?.pickup_enabled === false) {
      return NextResponse.json(
        { success: false, error: 'Self-pickup is not currently available', code: 'PICKUP_DISABLED' },
        { status: 400 }
      )
    }

    // Reject ASAP orders outside the store's working hours. Hours are
    // evaluated in store time (Asia/Kuala_Lumpur), so previews, local dev and
    // staff devices close at the same minute. A missing map keeps the store
    // open, matching the admin default.
    const operatingHours = (storeSettings?.operating_hours ??
      null) as OperatingHours | null

    if (operatingHours && fulfillmentType === 'asap') {
      const status = getStoreStatus(operatingHours)
      if (!status.isOpen) {
        const todayHours = formatTodayHours(operatingHours)
        return NextResponse.json(
          {
            success: false,
            error: status.nextOpen
              ? `We are currently closed. We open ${formatNextOpenTime(status.nextOpen)}.`
              : todayHours
                ? `We are currently closed. Our hours today are ${todayHours}.`
                : 'We are currently closed. Please check our operating hours.',
            code: 'STORE_CLOSED',
          },
          { status: 400 }
        )
      }
    }

    // Validate scheduled orders
    let dispatchAfter: string | null = null
    if (fulfillmentType === 'scheduled') {
      if (!scheduledFor) {
        return NextResponse.json(
          { success: false, error: 'Scheduled orders require a pickup/delivery time', code: 'MISSING_SCHEDULE' },
          { status: 400 }
        )
      }

      const scheduledDate = new Date(scheduledFor)
      const now = new Date()
      const minLead = new Date(now.getTime() + kitchenLeadMinutes * 60 * 1000)
      const maxDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)

      if (scheduledDate < minLead) {
        return NextResponse.json(
          { success: false, error: `Minimum ${kitchenLeadMinutes} minutes lead time required`, code: 'INSUFFICIENT_LEAD_TIME' },
          { status: 400 }
        )
      }

      if (scheduledDate > maxDate) {
        return NextResponse.json(
          { success: false, error: 'Cannot schedule more than 7 days ahead', code: 'TOO_FAR_AHEAD' },
          { status: 400 }
        )
      }

      // Check operating hours in store time (Asia/Kuala_Lumpur), not the
      // server's local time. A missing day reads as closed; a split day (lunch
      // then dinner) accepts a slot inside either window.
      if (operatingHours) {
        const { day, minutes } = getStoreTime(scheduledDate)
        const dayHours = operatingHours[day]

        if (!isValidDayHours(dayHours)) {
          return NextResponse.json(
            { success: false, error: 'Selected time is outside operating hours', code: 'OUTSIDE_HOURS' },
            { status: 400 }
          )
        }

        if (!isOpenAtMinutes(dayWindows(dayHours), minutes)) {
          return NextResponse.json(
            { success: false, error: 'Selected time is outside operating hours', code: 'OUTSIDE_HOURS' },
            { status: 400 }
          )
        }
      }

      // Calculate dispatch time (scheduled time minus kitchen lead time)
      dispatchAfter = new Date(scheduledDate.getTime() - kitchenLeadMinutes * 60 * 1000).toISOString()
    }

    // Resolve customer ID from auth user
    const { data: customer } = await supabase
      .from('customers')
      .select('id')
      .eq('auth_user_id', user.id)
      .maybeSingle()

    let customerId: string | null = customer?.id ?? null

    if (!customerId) {
      const { data: newCustomer, error: customerError } = await supabase
        .from('customers')
        .insert({
          auth_user_id: user.id,
          name: user.user_metadata?.full_name || deliveryAddress.fullName || '',
          phone: deliveryAddress.phone || '',
        })
        .select('id')
        .single()

      if (customerError || !newCustomer) {
        console.error('[API] Failed to create customer:', customerError)
        return NextResponse.json(
          { success: false, error: 'Unable to create customer profile', code: 'CUSTOMER_FAILED' },
          { status: 500 }
        )
      }
      customerId = newCustomer.id
    }

    // ── Promo validation and discount calculation ──────────────────
    // This snapshot is the single source of truth for the order total, the
    // application rows and the database claim below. Re-reading promo codes
    // later can disagree with the amount the customer actually approved.
    let totalDiscountCents = 0
    let orderPromoCodeId: string | null = null
    const appliedPromos: Array<{
      promo_id: string
      scope: 'order' | 'delivery'
      discount_cents: number
    }> = []

    if (promoCodes.length > 0) {
      const now = new Date().toISOString()
      const byScope = new Map<string, (typeof promoCodes)[number]>()
      for (const entry of promoCodes) {
        if (!byScope.has(entry.scope)) byScope.set(entry.scope, entry)
      }

      for (const entry of byScope.values()) {
        const { data: promo, error: promoError } = await supabase
          .from('promo_codes')
          .select('*')
          .eq('code', entry.code.toLowerCase())
          .eq('scope', entry.scope)
          .eq('is_active', true)
          .gte('valid_until', now)
          .lte('valid_from', now)
          .maybeSingle()

        if (promoError || !promo) continue
        if (promo.max_uses !== null && promo.current_uses >= promo.max_uses) continue

        const base = promo.scope === 'delivery' ? effectiveDeliveryFee : subtotalCents
        if (promo.min_order_amount_cents && base < promo.min_order_amount_cents) continue

        let discountCents = promo.discount_type === 'percentage'
          ? Math.round((base * promo.discount_value) / 100)
          : promo.discount_value

        const maxCap = promo.max_discount_cents ?? base
        discountCents = Math.min(discountCents, maxCap, base)

        if (discountCents <= 0) continue

        totalDiscountCents += discountCents
        appliedPromos.push({
          promo_id: promo.id,
          scope: promo.scope,
          discount_cents: discountCents,
        })
        if (promo.scope === 'order' && !orderPromoCodeId) {
          orderPromoCodeId = promo.id
        }
      }
    }

    // Each promo discount is already capped at its own base (subtotal or
    // delivery fee), so the applied snapshot cannot exceed the cart total.
    // Keep the snapshot and the persisted order in exact agreement for the
    // claim's sum check.
    const totalCents = subtotalCents + effectiveDeliveryFee - totalDiscountCents

    // Free Stripe sessions have no payment intent and cannot be finalized by
    // the existing paid-session fulfillment flow.
    if (paymentMethod === 'stripe' && totalCents === 0) {
      return NextResponse.json(
        { success: false, error: 'Free orders are not supported. Please adjust your promotions or cart.', code: 'ZERO_TOTAL_UNSUPPORTED' },
        { status: 400 }
      )
    }

    // Generate the order number before the gateway call so it can be used in
    // the Stripe coupon metadata and the Billplz bill description.
    const orderNumber = generateOrderNumber()

    // Create order

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert({
        order_number: orderNumber,
        customer_id: customerId,
        customer_name: deliveryAddress.fullName || user.user_metadata?.full_name || '',
        customer_phone: deliveryAddress.phone || '',
        customer_email: user.email?.trim().toLowerCase() || null,
        status: 'pending',
        subtotal_cents: subtotalCents,
        delivery_fee_cents: effectiveDeliveryFee,
        discount_cents: totalDiscountCents,
        total_cents: totalCents,
        promo_code_id: orderPromoCodeId,
        delivery_address_json: deliveryType === 'delivery' ? {
          ...deliveryAddress,
          // Ensure lat/lng is preserved for v3 API
          latitude: deliveryAddress.latitude,
          longitude: deliveryAddress.longitude,
        } : null,
        order_kind: 'standard',
        delivery_type: deliveryType,
        fulfillment_type: fulfillmentType,
        scheduled_for: scheduledFor || null,
        dispatch_after: dispatchAfter,
        dispatch_status: fulfillmentType === 'scheduled' ? 'queued' : 'not_ready',
        kitchen_lead_minutes: kitchenLeadMinutes,
        include_cutlery: effectiveIncludeCutlery,
        stripe_session_id: null,
        payment_method: paymentMethod,
      })
      .select('id')
      .single()

    if (orderError || !order) {
      console.error('[API] Failed to create order:', orderError)
      return NextResponse.json(
        { success: false, error: 'Unable to create order. Please try again.', code: 'ORDER_FAILED' },
        { status: 500 }
      )
    }

    // Create shipment draft if quotation data is provided (delivery orders only)
    if (deliveryType === 'delivery' && quotationId && stopIds && priceBreakdown) {
      const fullAddress = deliveryAddress.address || [
        deliveryAddress.address_line1,
        deliveryAddress.address_line2,
        deliveryAddress.city,
        deliveryAddress.state,
        deliveryAddress.postalCode,
      ].filter(Boolean).join(', ')

      await supabase.from('lalamove_shipments').insert({
        order_id: order.id,
        quotation_id: quotationId,
        service_type: serviceType || env.LALAMOVE_DEFAULT_STANDARD_SERVICE_TYPE || 'MOTORCYCLE',
        dispatch_status: 'quoted',
        quoted_fee_cents: effectiveDeliveryFee,
        currency: priceBreakdown.currency || 'MYR',
        sender_json: {
          name: 'Mad Krapow Store',
          phone: env.STORE_PHONE,
          address: env.STORE_ADDRESS,
          latitude: env.STORE_LATITUDE,
          longitude: env.STORE_LONGITUDE,
        },
        recipient_json: {
          name: deliveryAddress.fullName,
          phone: deliveryAddress.phone,
          address: fullAddress,
          latitude: deliveryAddress.latitude || 0,
          longitude: deliveryAddress.longitude || 0,
          postal_code: deliveryAddress.postalCode || '',
        },
        stop_ids: stopIds,
        quote_expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), // 5 min validity
        schedule_at: scheduledFor || null,
      })
    }

    // Insert order items
    const orderItems = validatedItems.map(item => ({
      order_id: order.id,
      menu_item_id: item.id,
      menu_item_name: item.dbName,
      menu_item_price_cents: item.dbPriceCents,
      quantity: item.quantity,
      line_total_cents: item.lineTotalCents,
      notes: item.validatedModifiers.length > 0 ? item.validatedModifiers.map(m => m.name).join(', ') : null,
      image_url: item.dbImageUrl || null,
    }))

    const { data: insertedItems, error: itemsError } = await supabase
      .from('order_items')
      .insert(orderItems)
      .select('id')

    if (itemsError || !insertedItems) {
      console.error('[API] Failed to insert order items:', itemsError)
      // Clean up the order
      await supabase.from('orders').delete().eq('id', order.id)
      return NextResponse.json(
        { success: false, error: 'Unable to create order items', code: 'ITEMS_FAILED' },
        { status: 500 }
      )
    }

    // Insert order item modifiers
    const orderItemModifiers: Array<{
      order_item_id: string
      modifier_id: string
      modifier_name: string
      modifier_price_delta_cents: number
    }> = []

    validatedItems.forEach((item, itemIndex) => {
      for (const mod of item.validatedModifiers) {
        orderItemModifiers.push({
          order_item_id: insertedItems[itemIndex].id,
          modifier_id: mod.id,
          modifier_name: mod.name,
          modifier_price_delta_cents: mod.price_delta_cents,
        })
      }
    })

    if (orderItemModifiers.length > 0) {
      const { error: modError } = await supabase
        .from('order_item_modifiers')
        .insert(orderItemModifiers)

      if (modError) {
        console.error('[API] Failed to insert order item modifiers:', modError)
        // Non-fatal: order and items exist, modifiers are supplementary
      }
    }

    // ── Claim promo usage before a payment link can exist ─────────
    // The cap check above runs outside a transaction, so two customers can
    // both pass it. claim_order_promos locks every selected promo, revalidates
    // the exact discounts this request calculated and increments all counters
    // in one transaction. No gateway request is made unless it succeeds.
    if (appliedPromos.length > 0) {
      const claimPromos = async (): Promise<PromoClaimError> => {
        try {
          const result = await supabase.rpc('claim_order_promos', {
            p_order_id: order.id,
            p_promos: appliedPromos,
          })
          return result.error
        } catch (error) {
          console.error('[API] Promo claim request threw:', error)
          return {
            code: 'CLAIM_EXCEPTION',
            message: error instanceof Error ? error.message : 'Unknown error',
          }
        }
      }

      const isPromoUnavailable = (error: PromoClaimError): boolean =>
        error?.code === 'P0001' &&
        typeof error.message === 'string' &&
        error.message.includes('PROMO_UNAVAILABLE')

      const deleteUnpayableOrder = async (): Promise<void> => {
        try {
          const { error: deleteError } = await supabase.from('orders').delete().eq('id', order.id)
          if (deleteError) {
            console.error('[API] Failed to delete unpayable order after promo claim failure:', deleteError)
          }
        } catch (deleteException) {
          console.error('[API] Deleting unpayable order after promo claim failure threw:', deleteException)
        }
      }

      const promoUnavailableResponse = (): NextResponse<CheckoutResult> =>
        NextResponse.json(
          {
            success: false,
            error: 'One of your promo codes is no longer available. Please review your cart and try again.',
            code: 'PROMO_UNAVAILABLE',
          },
          { status: 409 }
        )

      const claimError = await claimPromos()

      if (claimError) {
        console.error('[API] Failed to claim promo usage:', claimError)

        // A definitive PROMO_UNAVAILABLE proves the function raised and rolled
        // back: no applications were written and no counter moved, so the
        // pending order is safe to remove.
        if (isPromoUnavailable(claimError)) {
          await deleteUnpayableOrder()
          return promoUnavailableResponse()
        }

        // Any other error is ambiguous: the response can be lost after the
        // claim commits, or arrive while the claim is still in flight. The RPC
        // is idempotent for the same order + promos, so retry it. A retry that
        // meets an in-flight claim waits on the order row lock and then returns
        // early once the first claim commits.
        const retryError = await claimPromos()

        if (!retryError) {
          console.warn('[API] Promo claim retry succeeded after an ambiguous error; continuing with the committed applications.')
        } else if (isPromoUnavailable(retryError)) {
          console.error('[API] Promo claim retry confirmed the promo is unavailable:', retryError)
          await deleteUnpayableOrder()
          return promoUnavailableResponse()
        } else {
          // Still inconclusive. Do not delete: the order may own claimed
          // capacity, and deleting it would cascade the application rows away
          // while the counters stay incremented. Leave the pending order for
          // reconciliation instead.
          console.error('[API] Promo claim remained inconclusive after retry; leaving the pending order for reconciliation:', retryError)
          return NextResponse.json(
            { success: false, error: 'Unable to apply promo codes. Please try again.', code: 'PROMO_CLAIM_FAILED' },
            { status: 500 }
          )
        }
      }
    }

    // ── Hand off to the selected payment gateway ───────────────────
    if (paymentMethod === 'billplz') {
      const publicUrl = env.NEXT_PUBLIC_URL.replace(/\/+$/, '')
      const callbackUrl = env.BILLPLZ_CALLBACK_URL ?? `${publicUrl}/api/webhooks/billplz`
      // Local sandbox testing often fronts the app with a tunnel while
      // NEXT_PUBLIC_URL still points at the production site. Use the tunnel
      // origin for the customer redirect when one is configured.
      const redirectBase = (env.BILLPLZ_REDIRECT_BASE_URL ?? publicUrl).replace(/\/+$/, '')
      const redirectUrl = `${redirectBase}/order/success?orderId=${encodeURIComponent(order.id)}`
      const customerName = (
        deliveryAddress.fullName ||
        user.user_metadata?.full_name ||
        'Mad Krapow Customer'
      ).slice(0, 255)

      try {
        const bill = await createBill({
          email: billplzEmail,
          mobile: billplzMobile,
          name: customerName,
          amountCents: totalCents,
          description: `Mad Krapow order ${orderNumber}`,
          callbackUrl,
          redirectUrl,
          reference1: order.id,
          reference2: orderNumber,
        })

        const { error: billUpdateError } = await supabase
          .from('orders')
          .update({ billplz_bill_id: bill.id })
          .eq('id', order.id)

        if (billUpdateError) {
          // The bill exists and the customer can still pay it, and the webhook
          // can recover the order from reference_1, so do not fail the request.
          console.error('[API] Failed to store Billplz bill id:', billUpdateError)
        }

        return NextResponse.json(
          {
            success: true,
            checkoutUrl: bill.url,
            sessionId: bill.id,
            provider: 'billplz',
          },
          { status: 200 }
        )
      } catch (billError) {
        console.error('[API] Failed to create Billplz bill:', billError)
        // No usable payment URL exists, so cancel the order rather than leave
        // an unpayable pending order in the kitchen queue.
        await supabase
          .from('orders')
          .update({ status: 'cancelled' })
          .eq('id', order.id)

        return NextResponse.json(
          {
            success: false,
            error: 'Unable to start online banking payment. Please try again.',
            code: 'BILLPLZ_FAILED',
          },
          { status: 502 }
        )
      }
    }

    const stripeSecretKey = env.STRIPE_SECRET_KEY
    if (!stripeSecretKey) {
      console.error('[API] STRIPE_SECRET_KEY not configured')
      await supabase.from('orders').update({ status: 'cancelled' }).eq('id', order.id)
      return NextResponse.json(
        {
          success: false,
          error: 'Stripe payment is not available right now. Please choose online banking.',
          code: 'STRIPE_NOT_CONFIGURED',
        },
        { status: 503 }
      )
    }

    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: STRIPE_API_VERSION,
    })

    // ── Apply the complete validated discount to Stripe ───────────
    const stripeCouponIds: string[] = []
    if (totalDiscountCents > 0) {
      const coupon = await stripe.coupons.create({
        amount_off: totalDiscountCents,
        currency: 'myr',
        duration: 'once',
        max_redemptions: 1,
        metadata: {
          ...(orderPromoCodeId ? { promo_code_id: orderPromoCodeId } : {}),
          order_number: orderNumber,
        },
      })
      stripeCouponIds.push(coupon.id)
    }

    // Create Stripe Checkout Session
    const lineItems: NonNullable<Parameters<typeof stripe.checkout.sessions.create>[0]>['line_items'] = validatedItems.map((item) => {
      const modifierSuffix = item.validatedModifiers.length > 0
        ? ` (${item.validatedModifiers.map(m => m.name).join(', ')})`
        : ''
      return {
        price_data: {
          currency: 'myr',
          product_data: {
            name: `${item.dbName}${modifierSuffix}`,
            images: item.image ? [item.image] : undefined,
            metadata: {
              menu_item_id: item.id,
            },
          },
          unit_amount: item.unitPriceCents,
        },
        quantity: item.quantity,
      }
    })

    if (effectiveDeliveryFee > 0) {
      lineItems.push({
        price_data: {
          currency: 'myr',
          product_data: {
            name: 'Delivery Fee',
          },
          unit_amount: effectiveDeliveryFee,
        },
        quantity: 1,
      })
    }

    const session = await stripe.checkout.sessions.create({
      allowed_payment_method_types: STRIPE_CHECKOUT_PAYMENT_METHOD_TYPES,
      line_items: lineItems,
      mode: 'payment',
      discounts: stripeCouponIds.length > 0
        ? stripeCouponIds.map(id => ({ coupon: id }))
        : undefined,
      success_url: `${env.NEXT_PUBLIC_URL}/order/success?orderId=${order.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.NEXT_PUBLIC_URL}/checkout`,
      metadata: {
        order_id: order.id,
        customer_id: customerId,
        customer_email: user.email || '',
      },
      customer_email: user.email || undefined,
      shipping_address_collection: deliveryType === 'delivery'
        ? { allowed_countries: ['MY'] }
        : undefined,
      billing_address_collection: 'required',
    })

    if (!session.url) {
      console.error('[API] Stripe session created but no URL')
      return NextResponse.json(
        { success: false, error: 'Unable to create checkout session', code: 'SESSION_FAILED' },
        { status: 500 }
      )
    }

    // Only expose the payment URL after the order confirms its session ID.
    try {
      const { data: updatedOrder, error: updateError } = await supabase
        .from('orders')
        .update({ stripe_session_id: session.id })
        .eq('id', order.id)
        .select('id')
        .maybeSingle()

      if (updateError || !updatedOrder) throw updateError || new Error('Order not found')
    } catch (updateError) {
      console.error('[API] Failed to persist Stripe session:', { orderId: order.id, sessionId: session.id, error: updateError })
      try {
        await stripe.checkout.sessions.expire(session.id)
      } catch (expireError) {
        console.error('[API] Failed to expire Stripe session:', { orderId: order.id, sessionId: session.id, error: expireError })
      }
      return NextResponse.json(
        { success: false, error: 'Unable to process checkout. Please try again.', code: 'CHECKOUT_FAILED' },
        { status: 500 }
      )
    }

    return NextResponse.json(
      {
        success: true,
        checkoutUrl: session.url,
        sessionId: session.id,
        provider: 'stripe',
      },
      { status: 200 }
    )
  } catch (error) {
    console.error('[API] /api/checkout/create:', error)

    const errorMessage = error instanceof Error ? error.message : 'Unknown error'

    return NextResponse.json(
      {
        success: false,
        error: errorMessage.includes('authentication')
          ? 'Payment service unavailable. Please try again later.'
          : 'Unable to process checkout. Please try again.',
        code: 'CHECKOUT_FAILED',
      },
      { status: 500 }
    )
  }
}
