import { sendTelegramCatalogueItem } from '@/lib/bots/telegram-catalogue'
import { TELEGRAM_PICKUP_HELP as HELP } from '@/lib/bots/telegram-commands'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServerClient } from '@supabase/ssr'
import { NextRequest, NextResponse } from 'next/server'
import { cancelPickup, checkoutPickup } from '@/lib/bots/checkout'
import { clearSession, getOrCreateSession, updateState, type BotSession, type CartItem, type CartModifier } from '@/lib/bots/conversation'
import { processBotEvent } from '@/lib/bots/events'
import { telegramCanStart, telegramDeployment, telegramRuntimeReady, telegramUserAllowed } from '@/lib/bots/telegram-deployment'
import { pickupEstimate, pickupOrderCode, pickupStatusLabel, telegramClip, telegramPage } from '@/lib/bots/telegram-ux'
import { getBotItemWithModifiers, getBotMenu, type BotItemWithAllModifiers } from '@/lib/bots/menu'
import { getFreshBotSettings, getOperatingHoursForBot, type BotSettings } from '@/lib/bots/settings'
import {
  answerCallbackQuery, formatPriceCents, getTelegramWebhookSecret, sendTelegramMessage,
  type InlineKeyboardButton,
} from '@/lib/bots/telegram'

type TelegramChat = { id: number; type: string }
type TelegramUser = { id: number; first_name: string; last_name?: string }
type TelegramUpdate = {
  update_id: number
  message?: { chat?: TelegramChat; from?: TelegramUser; text?: string; contact?: { phone_number: string; user_id?: number; first_name: string; last_name?: string } }
  callback_query?: { id: string; data?: string; from?: TelegramUser; message?: { chat?: TelegramChat } }
}

type Context = {
  chatId: number
  user: TelegramUser
  session: BotSession
  settings: BotSettings | null
  ordering: boolean
  instructions: string | null
}
type ModifierGroup = BotItemWithAllModifiers['modifier_groups'][number]
const CONTACT_PROMPT = 'Enter your name and Malaysian mobile number, e.g. John Doe +60123456789. You can also share your own contact below.'
const CONTACT_KEYBOARD = { keyboard: [[{ text: 'Share my phone number', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }
const menu = { text: 'Browse pickup menu', callback_data: 'menu' }
const cart = { text: 'View cart', callback_data: 'cart' }
const statusButton = { text: 'Check order status', callback_data: 'status' }
const PAUSED = 'New pickup orders are paused right now. You can still check your order status, finish an existing payment with /pay, or cancel an unpaid checkout with /cancel.'
const READY = 'Please wait for “Ready for pickup” before heading over. Show your order code at pickup.'
const MAX_CART_LINES = 100 // Also enforced by reserve_bot_pickup.

function db() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Bot database is not configured')
  return createServerClient(url, key, { cookies: { getAll: () => [], setAll: () => {} } })
}

function uuidKey() {
  return randomBytes(9).toString('base64url')
}

function cartKey(session: BotSession) {
  return createHash('sha256').update(JSON.stringify([session.id, session.cart_json])).digest('base64url').slice(0, 12)
}

function modifierKey(id: string): string | null {
  const hex = id.replaceAll('-', '')
  return /^[0-9a-f]{32}$/i.test(hex) ? Buffer.from(hex, 'hex').toString('base64url') : null
}

function userName(user: { first_name: string; last_name?: string }): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ').trim().slice(0, 100)
}

function boundedKeyboard(buttons: InlineKeyboardButton[][]) {
  return buttons.map(row => row.map(button => {
    if (button.callback_data && Buffer.byteLength(button.callback_data, 'utf8') > 64) throw new Error('Telegram callback exceeds 64 bytes')
    return { ...button, text: telegramClip(button.text, 64) }
  }))
}

function send(ctx: Context, text: string, buttons?: InlineKeyboardButton[][]) {
  return sendTelegramMessage(ctx.chatId, telegramClip(text, 4096),
    buttons ? { reply_markup: { inline_keyboard: boundedKeyboard(buttons) } } : {})
}

function draftFingerprint(session: BotSession) {
  return createHash('sha256').update(JSON.stringify([cartKey(session), session.current_state,
    session.selected_item_id, session.selected_modifier_group_index, session.draft_key])).digest('base64url').slice(0, 16)
}

function navigation(index: number, pages: number, key: (target: number) => string): InlineKeyboardButton[][] {
  if (pages < 2) return []
  const row = []
  if (index > 0) row.push({ text: '‹ Previous', callback_data: key(index - 1) })
  if (index + 1 < pages) row.push({ text: 'Next ›', callback_data: key(index + 1) })
  return [row]
}

function pageLabel(index: number, pages: number) {
  return pages > 1 ? ` (page ${index + 1} of ${pages})` : ''
}

function paused(ctx: Context) {
  return send(ctx, PAUSED, [[statusButton], [cart]])
}

function pickupContext(ctx: Context) {
  const hours = getOperatingHoursForBot(ctx.settings)
  return [hours.isOpen ? pickupEstimate(ctx.settings?.kitchen_lead_minutes) : null, READY, ctx.instructions ? telegramClip(ctx.instructions, 500) : null]
    .filter((line): line is string => Boolean(line))
}

function contactPrompt(ctx: Context) {
  return sendTelegramMessage(ctx.chatId, CONTACT_PROMPT, { reply_markup: CONTACT_KEYBOARD })
}

function lineTotal(line: CartItem) {
  return line.quantity * (line.priceCents + line.modifiers.reduce((sum, mod) => sum + mod.priceDeltaCents, 0))
}

function linesForCart(items: CartItem[]) {
  return items.map(line => {
    const options = line.modifiers.length ? ` (${telegramClip(line.modifiers.map(mod => mod.name).join(', '), 180)})` : ''
    return `${telegramClip(line.name, 100)}${options} ×${line.quantity} — ${formatPriceCents(lineTotal(line))}`
  })
}

const RESUME_DRAFT = { text: 'Resume selection or checkout', callback_data: 'resume_draft' }
const PAYMENT_ACTIONS = [
  [{ text: 'Resume payment', callback_data: 'pay' }],
  [{ text: 'Cancel pending checkout', callback_data: 'cancel_prompt' }],
]

function draftInProgress(session: BotSession) {
  return ['selecting_modifiers', 'entering_contact', 'confirming_order'].includes(session.current_state)
}

async function viewCart(ctx: Context, requested?: string, explicitEdit = false) {
  const pending = ctx.session.current_state === 'awaiting_payment'
  const preview = draftInProgress(ctx.session) && !explicitEdit
  const editing = ctx.ordering && !pending && !preview
  let session = ctx.session
  if (editing && session.current_state !== 'viewing_cart') {
    if (session.current_state === 'complete') session = await updateState(session.id, 'idle')
    session = await updateState(session.id, 'viewing_cart', { draftKey: null, draftModifiers: [], selectedItemId: null, selectedModifierGroupIndex: null })
  }
  const items = session.cart_json
  const key = cartKey(session)
  const page = telegramPage(items, requested, 6)
  const buttons = editing ? page.items.map((_, i) => {
    const at = page.start + i
    return [
      { text: `− #${at + 1}`, callback_data: `dec:${key}:${at}:${page.index}` },
      { text: `+ #${at + 1}`, callback_data: `inc:${key}:${at}:${page.index}` },
      { text: `Remove #${at + 1}`, callback_data: `rem:${key}:${at}:${page.index}` },
    ]
  }) : []
  return send(ctx, [
    items.length ? 'Your pickup cart' + pageLabel(page.index, page.pages) : 'Your cart is empty.',
    ...linesForCart(page.items).map((line, i) => `#${page.start + i + 1} ${line}`),
    ...(items.length ? [`Total: ${formatPriceCents(items.reduce((sum, item) => sum + lineTotal(item), 0))}`] : []),
    ...(pending ? ['Complete or cancel the pending checkout before editing your cart.']
      : !ctx.ordering ? ['New orders are paused. Your cart has not been changed.']
        : preview ? ['Your unfinished selection or checkout is saved.'] : []),
  ].join('\n'), [
    ...buttons, ...navigation(page.index, page.pages, target => `cart:${target}`), [menu], [statusButton],
    ...(pending ? PAYMENT_ACTIONS
      : ctx.ordering && preview ? [[RESUME_DRAFT], ...(items.length ? [[{ text: 'Edit cart (discard unfinished selection or checkout)', callback_data: `cart_edit:${draftFingerprint(session)}:${page.index}` }]] : [])]
        : editing && items.length ? [[{ text: 'Continue to pickup checkout', callback_data: `checkout:${key}` }]] : []),
  ])
}

async function browse(ctx: Context, requested?: string) {
  // Navigation is read-only. Selecting another dish is an explicit change,
  // but a Commands-menu tap must not discard an unfinished draft or contact.
  const categories = (await getBotMenu(db(), 'telegram-pickup')).filter(entry => entry.items.length > 0)
  const page = telegramPage(categories, requested)
  const hours = getOperatingHoursForBot(ctx.settings)
  const notice = !ctx.ordering ? 'New pickup orders are paused.' : !hours.isOpen
    ? (hours.nextOpenLabel ? `Ordering reopens ${hours.nextOpenLabel}. You can still browse.` : 'Ordering is closed. You can still browse.')
    : null
  const title = categories.length ? 'Choose a category for pickup' + pageLabel(page.index, page.pages) + ':' : 'No pickup menu items are available.'
  return send(ctx, [title, notice].filter(Boolean).join('\n'), [
    ...page.items.map(category => [{ text: category.name, callback_data: `cat:${category.id}` }]),
    ...navigation(page.index, page.pages, index => `menu:${index}`), [cart],
    ...(draftInProgress(ctx.session) && ctx.ordering ? [[RESUME_DRAFT]] : []),
  ])
}

async function category(ctx: Context, id: string, requested?: string) {
  const categories = await getBotMenu(db(), 'telegram-pickup')
  const selected = categories.find(entry => entry.id === id)
  const page = telegramPage(selected?.items ?? [], requested)
  return send(ctx, (selected ? telegramClip(selected.name, 120) + pageLabel(page.index, page.pages) : 'That category is no longer available.'), [
    ...page.items.map(item => [{
      text: `${telegramClip(item.name, 46)} — ${formatPriceCents(item.price_cents)}`,
      callback_data: `item:${item.id}`,
    }]),
    ...navigation(page.index, page.pages, index => `cat:${id}:${index}`), [menu], [cart],
  ])
}

function groupBounds(group: ModifierGroup) {
  return { min: Math.max(group.min_selections, group.is_required ? 1 : 0), max: group.max_selections }
}

function selectionsIn(group: ModifierGroup, draft: CartModifier[]) {
  return draft.filter(pick => group.modifiers.some(mod => mod.id === pick.modifierId))
}

function modifierDraft(session: BotSession, item: BotItemWithAllModifiers) {
  const groups = item.modifier_groups
  const selected = session.draft_modifiers ?? []
  const draft = selected.filter(pick => groups.some(group => group.modifiers.some(mod =>
    mod.is_available && mod.id === pick.modifierId &&
    mod.name === pick.name && mod.price_delta_cents === pick.priceDeltaCents,
  )))
  const savedIndex = session.selected_modifier_group_index
  let index = savedIndex !== null && Number.isSafeInteger(savedIndex) &&
    savedIndex >= 0 && savedIndex < groups.length ? savedIndex : 0
  // Losing a choice in a preceding group can make it incomplete again.
  const revisit = groups.slice(0, index).findIndex(group => {
    const count = selectionsIn(group, draft).length
    const { min, max } = groupBounds(group)
    return count < min || count > max
  })
  if (revisit >= 0) index = revisit
  const removed = draft.length !== selected.length
  const moved = index !== savedIndex
  const notice = [
    removed ? 'A selected option is unavailable or changed and was removed. Review the choices and price.' : null,
    moved ? 'The menu options changed. Review this selection before continuing.' : null,
  ].filter(Boolean).join('\n')
  return { index, draft, notice, refresh: removed || moved || !session.draft_key }
}

function modifierButtonKey(draftKey: string, item: BotItemWithAllModifiers) {
  // Keep buttons short but invalidate them if a group shifts into a saved index.
  return createHash('sha256').update(JSON.stringify([draftKey, item.modifier_groups.map(group => group.id)]))
    .digest('base64url').slice(0, 12)
}

async function promptItem(ctx: Context, item: BotItemWithAllModifiers, requested?: string, showPhoto = false) {
  const { index, draft, notice, refresh } = modifierDraft(ctx.session, item)
  const draftKey = refresh ? uuidKey() : ctx.session.draft_key!
  if (refresh) {
    // Invalidate the old Add/Done button before presenting changed choices.
    await updateState(ctx.session.id, 'selecting_modifiers', {
      selectedModifierGroupIndex: index, draftModifiers: draft, draftKey,
    })
    requested = undefined
  }
  const key = modifierButtonKey(draftKey, item)
  const group = item.modifier_groups[index]
  // A single dish card when explicitly selected. Changing a modifier,
  // resuming or recovering an update redraws controls without another photo.
  const display = (buttons: InlineKeyboardButton[][], details?: string) => {
    const description = [notice, details].filter(Boolean).join('\n')
    return showPhoto
      ? sendTelegramCatalogueItem({ chatId: ctx.chatId, item, details: description,
        markup: { inline_keyboard: boundedKeyboard(buttons) } })
      : send(ctx, [telegramClip(item.name, 120) + ' — ' + formatPriceCents(item.price_cents), description]
          .filter(Boolean).join('\n'), buttons)
  }
  if (item.modifier_groups.length === 0) {
    return display([
      [{ text: 'Add to cart', callback_data: `m:${key}:done` }], [menu], [cart],
    ])
  }
  const { min, max } = groupBounds(group)
  if (group.modifiers.filter(mod => mod.is_available).length < min) {
    return send(ctx, [notice, 'This item does not have enough available options. Please choose another item.']
      .filter(Boolean).join('\n'), [[menu], [cart]])
  }
  const count = selectionsIn(group, draft).length
  const available = group.modifiers.flatMap(mod => {
    const shortId = modifierKey(mod.id)
    return mod.is_available && shortId ? [{ mod, shortId }] : []
  })
  const page = telegramPage(available, requested)
  const buttons: InlineKeyboardButton[][] = page.items.map(({ mod, shortId }) => {
    return [{
      text: `${draft.some(pick => pick.modifierId === mod.id) ? '✓ ' : ''}${telegramClip(mod.name, 46)}${mod.price_delta_cents ? ` (${formatPriceCents(mod.price_delta_cents)})` : ''}`,
      callback_data: `m:${key}:${shortId}:${page.index}`,
    }]
  })
  buttons.push(...navigation(page.index, page.pages, index => `opts:${key}:${index}`))
  if (count >= min && count <= max) {
    const final = index === item.modifier_groups.length - 1
    const total = item.price_cents + draft.reduce((n, value) => n + value.priceDeltaCents, 0)
    const action = final
      ? (count === 0 ? 'Skip & add to cart' : 'Add to cart') + ' · ' + formatPriceCents(total)
      : count === 0 ? 'Skip' : 'Done'
    buttons.push([{ text: action, callback_data: `m:${key}:${count === 0 ? 'skip' : 'done'}` }])
  }
  buttons.push([menu], [cart])
  return display(buttons, `${telegramClip(group.name, 120)}${pageLabel(page.index, page.pages)}\nChoose ${min === max ? min : `${min}–${max}`}. Selected: ${count}.`)
}

async function selectItem(ctx: Context, itemId: string, replacement?: string) {
  const item = await getBotItemWithModifiers(db(), itemId, 'telegram-pickup')
  if (!item?.is_available) return send(ctx, 'That item is no longer available.', [[menu]])
  if (ctx.session.current_state === 'selecting_modifiers' && ctx.session.selected_item_id === item.id &&
      ctx.session.draft_key && ctx.session.selected_modifier_group_index != null) {
    return promptItem(ctx, item)
  }
  if (replacement && (!draftInProgress(ctx.session) || replacement !== draftFingerprint(ctx.session))) {
    return send(ctx, 'That selection has changed. Please use the latest menu or cart.', [[menu], [cart]])
  }
  if (draftInProgress(ctx.session) && !replacement) {
    // An old dish button is not consent to discard a partially built selection.
    return send(ctx, 'Replace your unfinished selection or checkout with ' + telegramClip(item.name, 120) +
      '? Items already in your cart will stay there.', [
      [{ text: 'Replace unfinished selection', callback_data: 'replace:' + item.id + ':' + draftFingerprint(ctx.session) }],
      [RESUME_DRAFT], [cart],
    ])
  }
  // Passive browsing didn't advance the conversation state. Follow the
  // existing transition graph only when the customer actually picks a dish.
  let step = ctx.session
  if (step.current_state === 'complete') step = await updateState(step.id, 'idle')
  if (step.current_state === 'awaiting_payment') return viewCart(ctx)
  if (step.current_state === 'entering_contact' || step.current_state === 'entering_address') {
    step = await updateState(step.id, 'viewing_cart')
  }
  if (step.current_state !== 'browsing_menu' && step.current_state !== 'selecting_modifiers') {
    step = await updateState(step.id, 'browsing_menu')
  }
  const session = await updateState(step.id, 'selecting_modifiers', {
    selectedItemId: item.id, selectedModifierGroupIndex: 0, draftKey: uuidKey(), draftModifiers: [],
  })
  return promptItem({ ...ctx, session }, item, undefined, true)
}

async function changeModifier(ctx: Context, key: string, choice: string, requested?: string, navigate = false) {
  const session = ctx.session
  if (session.current_state !== 'selecting_modifiers') {
    return send(ctx, 'This menu button has expired. Use the latest message or open the menu again.', [[menu], [cart]])
  }
  const item = session.selected_item_id ? await getBotItemWithModifiers(db(), session.selected_item_id, 'telegram-pickup') : null
  if (!item?.is_available) return send(ctx, 'That item is no longer available.', [[menu]])
  const { index, draft, refresh } = modifierDraft(session, item)
  if (refresh || !session.draft_key || modifierButtonKey(session.draft_key, item) !== key) return promptItem(ctx, item)
  if (navigate) return promptItem(ctx, item, requested)
  const group = item.modifier_groups[index]
  if (/^[A-Za-z0-9_-]{22}$/.test(choice)) {
    const modifier = group?.modifiers.find(candidate => modifierKey(candidate.id) === choice)
    if (!modifier?.is_available) return send(ctx, 'That choice is no longer available.', [[menu]])
    const alreadySelected = draft.some(pick => pick.modifierId === modifier.id)
    if (!alreadySelected && selectionsIn(group, draft).length >= groupBounds(group).max) {
      return send(ctx, 'Remove a selected option before choosing another.')
    }
    const nextDraft = alreadySelected
      ? draft.filter(pick => pick.modifierId !== modifier.id)
      : [...draft, { modifierId: modifier.id, name: modifier.name, priceDeltaCents: modifier.price_delta_cents }]
    const updated = await updateState(session.id, 'selecting_modifiers', { draftModifiers: nextDraft, draftKey: uuidKey() })
    return promptItem({ ...ctx, session: updated }, item, requested)
  }
  if (choice !== 'done' && choice !== 'skip') return
  if (group) {
    const { min, max } = groupBounds(group)
    if (group.modifiers.filter(mod => mod.is_available).length < min) {
      return send(ctx, 'This item does not have enough available options. Please choose another item.', [[menu], [cart]])
    }
    const count = selectionsIn(group, draft).length
    if (count < min || count > max || (choice === 'skip' && count !== 0)) return promptItem(ctx, item)
  } else if (choice !== 'done' || item.modifier_groups.length !== 0) return
  if (index + 1 < item.modifier_groups.length) {
    const updated = await updateState(session.id, 'selecting_modifiers', { selectedModifierGroupIndex: index + 1, draftModifiers: draft, draftKey: uuidKey() })
    return promptItem({ ...ctx, session: updated }, item)
  }
  if (item.modifier_groups.some(g => {
    const count = selectionsIn(g, draft).length
    const { min, max } = groupBounds(g)
    return count < min || count > max
  })) return send(ctx, 'The menu choices changed. Please select the item again.', [[menu]])
  if (session.cart_json.length >= MAX_CART_LINES) {
    return send(ctx, `Your cart already has ${MAX_CART_LINES} lines. Remove a line before adding another item.`, [[
      { text: 'Edit cart (discard unfinished selection)', callback_data: `cart_edit:${draftFingerprint(session)}:0` },
    ], [cart]])
  }
  const line = { menuItemId: item.id, name: item.name, priceCents: item.price_cents, quantity: 1, modifiers: draft }
  await updateState(session.id, 'browsing_menu', {
    cart: [...session.cart_json, line], draftModifiers: [], draftKey: null, selectedItemId: null, selectedModifierGroupIndex: null,
  })
  return send(ctx, `Added ${telegramClip(line.name, 120)} to your cart (${formatPriceCents(lineTotal(line))}).`, [[menu], [cart]])
}

function normalizeMobile(value: string): string | null {
  const compact = value.replace(/[\s()-]+/g, '')
  const local = compact.replace(/^(?:\+?60|0)/, '')
  return /^(?:11\d{8}|1[02-9]\d{7})$/.test(local) && /^(?:\+?60|0)/.test(compact) ? `+60${local}` : null
}

const MAX_CONTACT_TEXT_LENGTH = 256

function parseTypedContact(input: string): { name: string; phone: string } | null {
  if (input.length > MAX_CONTACT_TEXT_LENGTH) return null
  const text = input.trim()
  // A mobile field has 8–24 characters, plus an optional leading "+".
  // Inspect only those possible suffix starts, beginning with the longest.
  for (let start = Math.max(1, text.length - 25); start <= text.length - 8; start++) {
    if (!/\s/.test(text[start - 1])) continue
    const field = text.slice(start)
    if (!/^\+?\d[\d\s()-]{7,23}$/.test(field)) continue
    const name = text.slice(0, start).trimEnd()
    if (!name || /[\r\n\u2028\u2029]/.test(name)) return null
    const phone = normalizeMobile(field)
    if (phone) return { name: name.slice(0, 100), phone }
  }
  return null
}

async function captureContact(ctx: Context, message: NonNullable<TelegramUpdate['message']>) {
  const shared = message.contact
  const contact = shared && shared.user_id === ctx.user.id && typeof shared.phone_number === 'string'
    ? { name: userName(shared), phone: normalizeMobile(shared.phone_number) }
    : typeof message.text === 'string' ? parseTypedContact(message.text) : null
  if (!contact?.name || !contact.phone || !ctx.session.cart_json.length) return contactPrompt(ctx)
  const { name, phone } = contact
  const draftKey = uuidKey()
  await updateState(ctx.session.id, 'confirming_order', { contact: { name, phone }, draftKey })
  await sendTelegramMessage(ctx.chatId, 'Contact saved for pickup.', { reply_markup: { remove_keyboard: true } })
  return sendSummary(ctx, name, phone, draftKey)
}

function sendSummary(ctx: Context, name: string, phone: string, key: string) {
  const items = ctx.session.cart_json
  const shown = items.slice(0, 7)
  return send(ctx, [
    'Review your pickup order',
    ...linesForCart(shown),
    ...(shown.length < items.length ? [`Plus ${items.length - shown.length} more cart lines. Use View cart to review all items.`] : []),
    `Total: ${formatPriceCents(items.reduce((sum, line) => sum + lineTotal(line), 0))}`,
    `Contact: ${name} ${phone}`,
    ...pickupContext(ctx),
  ].join('\n'), [
    [{ text: 'Confirm & pay', callback_data: `confirm:${key}` }],
    [{ text: 'Edit contact', callback_data: `contact:${key}` }, cart],
  ])
}

async function offerPayment(ctx: Context) {
  let order: Awaited<ReturnType<typeof checkoutPickup>>
  try {
    order = await checkoutPickup(ctx.session)
  } catch (error) {
    return send(ctx, error instanceof Error ? error.message : 'Unable to open checkout. Please try again.')
  }
  // Do not swallow a Telegram send failure: a retry can safely resume the same order.
  // The shared service returns the matching customer-facing display code when saved.
  return send(ctx, [`Pickup order #${order.orderNumber}. Use the button to pay.`, ...pickupContext(ctx)].join('\n'), [
    [{ text: 'Pay now', url: order.checkoutUrl }], [{ text: 'Cancel pending checkout', callback_data: 'cancel_prompt' }],
  ])
}

async function status(ctx: Context) {
  const { data, error } = await db().from('orders').select('order_number,display_code,status,total_cents')
    .eq('bot_session_id', ctx.session.id).eq('source', 'telegram').eq('delivery_type', 'self_pickup')
    .order('created_at', { ascending: false }).limit(3)
  if (error) throw new Error('Could not load Telegram order status')
  if (!data?.length) return send(ctx, 'You have no recent Telegram pickup orders.')
  const lines = data.map(order => `#${pickupOrderCode(order.display_code, order.order_number)} — ${pickupStatusLabel(order.status)} (${formatPriceCents(order.total_cents)})`)
  if (data.some(order => order.status === 'ready')) {
    lines.push('', 'Show your order code at pickup.')
    if (ctx.instructions) lines.push(telegramClip(ctx.instructions, 500))
  }
  return send(ctx, lines.join('\n'))
}

async function cancel(ctx: Context) {
  if (ctx.session.current_state === 'awaiting_payment') {
    // Bind the prompt to the pending checkout rather than the permanent Telegram chat/session ID.
    return send(ctx, 'Cancel your current unpaid pickup checkout? This will not cancel a paid order.', [[
      { text: 'Yes, cancel', callback_data: `cancel:${ctx.session.draft_key ?? 'missing'}` },
      { text: 'Back to payment', callback_data: 'pay' },
    ]])
  }
  await clearSession(ctx.session.id)
  return send(ctx, 'Cart cleared.', [[menu]])
}

async function dispatch(ctx: Context, update: TelegramUpdate, recover = false) {
  const callback = update.callback_query
  const message = update.message
  const command = typeof message?.text === 'string' ? message.text.trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s|$)/i)?.[1]?.toLowerCase() : undefined
  const [action, a, b, c] = typeof callback?.data === 'string' ? callback.data.split(':') : [command ?? '']
  const session = ctx.session
  if (callback && typeof callback.id === 'string') {
    // Query acknowledgement is UX-only and may expire; it cannot gate the update.
    await answerCallbackQuery(callback.id).catch(() => {})
  }
  if (action === 'status') return status(ctx)
  if (action === 'help') return send(ctx, HELP, [[menu], [cart], [statusButton],
    ...(session.current_state === 'awaiting_payment' ? PAYMENT_ACTIONS
      : draftInProgress(session) && ctx.ordering ? [[RESUME_DRAFT]] : []),
  ])
  // Browsing and onboarding never reach Stripe or reset an active cart.
  if (action === 'menu') return browse(ctx, a)
  if (action === 'cat') return category(ctx, a, b)
  if (action === 'cart') return viewCart(ctx, a)
  if (action === 'start') {
    if (session.current_state === 'awaiting_payment') return viewCart(ctx)
    return ctx.ordering
      ? send(ctx, 'Welcome to Mad Krapow. Order here for pickup. Choose your items, pay securely, then wait for a ready message.',
        [[menu], [cart], [statusButton], ...(draftInProgress(session) ? [[RESUME_DRAFT]] : [])])
      : paused(ctx)
  }
  if (recover) return recoverUpdate(ctx)
  if (action === 'resume_draft' && session.current_state !== 'awaiting_payment') return recoverUpdate(ctx)
  if (action === 'cancel_prompt' && session.current_state !== 'awaiting_payment') return send(ctx, 'That checkout is no longer pending.')
  if (session.current_state === 'awaiting_payment') {
    if (action === 'cancel' && callback) {
      if (!session.draft_key || a !== session.draft_key) {
        return send(ctx, 'That checkout confirmation is no longer current.', PAYMENT_ACTIONS)
      }
      try {
        await cancelPickup(session)
      } catch (error) {
        return send(ctx, error instanceof Error ? error.message : 'Unable to cancel the pending checkout.')
      }
      return send(ctx, 'Pending pickup checkout cancelled.', [[menu], [cart]])
    }
    if (action === 'cancel' || action === 'cancel_prompt') return cancel(ctx)
    if (action === 'confirm' && (!session.draft_key || a !== session.draft_key)) {
      return send(ctx, 'This confirmation is no longer current. Use /pay to resume the existing checkout.', [[statusButton]])
    }
    if (['pay', 'confirm'].includes(action)) return offerPayment(ctx)
    return send(ctx, 'Complete or cancel the pending checkout before editing your cart.', PAYMENT_ACTIONS)
  }
  switch (action) {
    case 'item': return ctx.ordering ? selectItem(ctx, a) : paused(ctx)
    case 'replace':
      if (!ctx.ordering) return paused(ctx)
      return callback && a && b && b === draftFingerprint(session)
        ? selectItem(ctx, a, b) : send(ctx, 'Please use the latest menu or cart.', [[menu], [cart]])
    case 'm': return ctx.ordering ? changeModifier(ctx, a, b, c) : paused(ctx)
    case 'opts': return ctx.ordering ? changeModifier(ctx, a, '', b, true) : paused(ctx)
    case 'cart_edit':
      if (!callback || !draftInProgress(session) || a !== draftFingerprint(session)) return viewCart(ctx)
      return viewCart(ctx, b, true)
    case 'inc':
    case 'dec':
    case 'rem': {
      if (!ctx.ordering) return paused(ctx)
      if (session.current_state !== 'viewing_cart' || a !== cartKey(session) || !/^\d+$/.test(b)) return viewCart(ctx)
      const index = Number(b)
      const item = session.cart_json[index]
      if (!item) return viewCart(ctx)
      const qty = item.quantity + (action === 'inc' ? 1 : -1)
      if (qty > 99) return send(ctx, 'Maximum 99 per line.', [[cart]])
      const edited = session.cart_json.flatMap((line, i) => i !== index
        ? [line]
        : qty > 0 && action !== 'rem' ? [{ ...line, quantity: qty }] : [])
      return viewCart({ ...ctx, session: await updateState(session.id, 'viewing_cart', { cart: edited }) }, c)
    }
    case 'checkout':
      if (!ctx.ordering) return paused(ctx)
      if (session.current_state === 'entering_contact' && a === cartKey(session)) return contactPrompt(ctx)
      if (session.current_state !== 'viewing_cart' || a !== cartKey(session) || !session.cart_json.length) return viewCart(ctx)
      await updateState(session.id, 'entering_contact', { draftKey: uuidKey() })
      return contactPrompt(ctx)
    case 'contact':
      if (!ctx.ordering) return paused(ctx)
      if (session.current_state !== 'confirming_order' || session.draft_key !== a) return
      await updateState(session.id, 'entering_contact', { draftKey: uuidKey() })
      return contactPrompt(ctx)
    case 'confirm':
    case 'pay':
      if (!ctx.ordering) return paused(ctx)
      // A resume button from an earlier order never confirms a new cart.
      if (action === 'confirm' && session.current_state === 'confirming_order' && session.draft_key && session.draft_key === a) {
        const hours = getOperatingHoursForBot(ctx.settings)
        if (!hours.isOpen) {
          return send(ctx, hours.nextOpenLabel
            ? `Pickup ordering is closed. We reopen ${hours.nextOpenLabel}. Your cart is saved.`
            : 'Pickup ordering is closed. Your cart is saved.', [[cart], [menu]])
        }
        return offerPayment(ctx)
      }
      return send(ctx, 'Open your cart to continue to checkout.', [[cart]])
    case 'cancel':
      if (callback) return send(ctx, 'That checkout is no longer pending.')
      return cancel(ctx)
    default: {
      if (!ctx.ordering) return callback ? undefined : paused(ctx)
      if (session.current_state === 'entering_contact' && message && !command) return captureContact(ctx, message)
      const { name, phone } = session.contact_json ?? {}
      if (session.current_state === 'confirming_order' && typeof name === 'string' && typeof phone === 'string' && session.draft_key && !callback) {
        return sendSummary(ctx, name, phone, session.draft_key)
      }
      if (!callback) return send(ctx, HELP, [[menu], [cart]])
    }
  }
}

async function recoverUpdate(ctx: Context) {
  const session = ctx.session
  if (session.current_state === 'awaiting_payment') return offerPayment(ctx)
  if (!ctx.ordering) return paused(ctx)
  if (session.current_state === 'entering_contact') return contactPrompt(ctx)
  if (session.current_state === 'confirming_order') {
    const { name, phone } = session.contact_json ?? {}
    if (typeof name === 'string' && typeof phone === 'string' && session.draft_key) return sendSummary(ctx, name, phone, session.draft_key)
  }
  if (session.current_state === 'selecting_modifiers' && session.selected_item_id) {
    const item = await getBotItemWithModifiers(db(), session.selected_item_id, 'telegram-pickup')
    if (item?.is_available) return promptItem(ctx, item)
  }
  return send(ctx, 'Your update was saved. Continue with your current cart or menu.', [[cart], [menu]])
}

function hasValidSecret(req: NextRequest, secret: string) {
  const token = Buffer.from(req.headers.get('x-telegram-bot-api-secret-token') || '')
  const expected = Buffer.from(secret)
  return token.length === expected.length && timingSafeEqual(token, expected)
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = getTelegramWebhookSecret()
  if (!secret) return NextResponse.json({ success: false }, { status: 503 })
  if (!hasValidSecret(req, secret)) return NextResponse.json({ success: false }, { status: 401 })
  const deployment = telegramDeployment()
  if (!deployment) {
    // A disabled deployment is a no-op; an explicitly configured but invalid
    // hosted deployment should let Telegram retry rather than consume updates.
    return process.env.TELEGRAM_PICKUP_MODE === undefined
      ? NextResponse.json({ success: true })
      : NextResponse.json({ success: false }, { status: 503 })
  }
  let update: TelegramUpdate
  try {
    update = await req.json()
  } catch {
    return NextResponse.json({ success: false }, { status: 400 })
  }
  const user = update?.callback_query?.from ?? update?.message?.from
  const chat = update?.callback_query?.message?.chat ?? update?.message?.chat
  if (!Number.isSafeInteger(update?.update_id) || !user || !chat || chat.type !== 'private' ||
      !Number.isSafeInteger(user.id) || chat.id !== user.id || !telegramUserAllowed(user.id)) {
    return NextResponse.json({ success: true })
  }
  try {
    if (!(await telegramRuntimeReady())) throw new Error('Telegram runtime is not ready')
    const settings = await getFreshBotSettings()
    if (!settings) throw new Error('Could not read Telegram bot settings')
    await processBotEvent('telegram', String(user.id), String(update.update_id), async (recover) => {
      const session = await getOrCreateSession('telegram', String(user.id))
      const ctx = { session, chatId: chat.id, user, settings, instructions: deployment.instructions, ordering: telegramCanStart(settings) }
      await dispatch(ctx, update, recover)
    })
    return NextResponse.json({ success: true })
  } catch {
    // Avoid logging an inbound payload/phone number and let Telegram re-deliver.
    console.error('[TelegramWebhook] Update processing did not complete')
    return NextResponse.json({ success: false }, { status: 503 })
  }
}
