import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotSession, SessionData } from '@/lib/bots/conversation'
import { POST } from '../webhook/route'
import { telegramApiUrl } from '@/lib/bots/telegram'

const h = vi.hoisted(() => ({
  secret: 'fixture_secret-1' as string | undefined,
  enabled: true,
  deployed: true,
  paused: false,
  ready: true,
  storeAvailable: true,
  minutes: null as number | null,
  instructions: null as string | null,
  closed: false,
  largeMenu: false,
  groupCount: 2,
  replacedGroup: false,
  soldOut: new Set<string>(),
  addonPrice: 250,
  orders: [] as { order_number: string; display_code: string | null; status: string; total_cents: number }[],
  orderFilters: vi.fn(),
  session: null as BotSession | null,
  seen: new Set<string>(),
  recovery: new Set<string>(),
  fetch: vi.fn(),
  checkout: vi.fn(),
  cancel: vi.fn(),
  writes: vi.fn(),
}))

const ids = {
  category: 'aaaabbbb-cccc-4ddd-8eee-ffffffffffff',
  item: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff1',
  group: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff2',
  sauce: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff3',
  spice: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff4',
  other: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff5',
  egg: 'aaaabbbb-cccc-4ddd-8eee-fffffffffff6',
}
const contact = 'John Doe +60123456789'
const user = { id: 12345, first_name: 'John' }
const privateChat = { id: user.id, type: 'private' }
const fakePay = { checkoutUrl: 'https://payments.example.test/checkout', orderId: ids.item, orderNumber: 'MK-676' }

vi.mock('@/lib/validators/env', () => ({
  env: { TELEGRAM_BOT_TOKEN: '12345:fixture-bot', get TELEGRAM_WEBHOOK_SECRET() { return h.secret } },
}))
vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn(() => ({
  from: (table: string) => {
    expect(table).toBe('orders')
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((...args: unknown[]) => { h.orderFilters(...args); return query }),
      order: vi.fn(() => query),
      limit: vi.fn(async () => ({ data: h.orders, error: null })),
    }
    return query
  },
})) }))
vi.mock('@/lib/bots/settings', () => ({
  getFreshBotSettings: vi.fn(() => Promise.resolve(h.storeAvailable
    ? { telegram_bot_enabled: h.enabled, pickup_enabled: true, kitchen_lead_minutes: h.minutes }
    : null)),
  getOperatingHoursForBot: vi.fn(() => ({ isOpen: !h.closed, nextOpenLabel: h.closed ? 'at 5 pm' : null })),
}))
vi.mock('@/lib/bots/telegram-deployment', () => ({
  telegramDeployment: () => h.deployed ? { mode: 'staging', paused: h.paused, instructions: h.instructions } : null,
  telegramRuntimeReady: async () => h.ready,
  telegramUserAllowed: (id: number) => process.env.TELEGRAM_ALLOWED_USER_IDS === String(id),
  telegramCanStart: (settings: { telegram_bot_enabled: boolean }) => h.deployed && !h.paused && settings.telegram_bot_enabled,
}))
vi.mock('@/lib/bots/events', () => ({
  processBotEvent: vi.fn(async (_platform, _user, eventId, action) => {
    if (h.seen.has(eventId)) return
    await action(h.recovery.has(eventId))
    h.seen.add(eventId)
  }),
}))
vi.mock('@/lib/bots/checkout', () => ({
  checkoutPickup: h.checkout,
  cancelPickup: h.cancel,
}))
vi.mock('@/lib/bots/conversation', () => ({
  getOrCreateSession: vi.fn(async () => h.session),
  updateState: vi.fn(async (_id: string, state: BotSession['current_state'], data: SessionData = {}) => {
    const s = h.session!
    h.writes(state, data)
    h.session = {
      ...s,
      current_state: state,
      ...(data.cart !== undefined ? { cart_json: data.cart } : {}),
      ...(data.contact !== undefined ? { contact_json: data.contact } : {}),
      ...(data.draftModifiers !== undefined ? { draft_modifiers: data.draftModifiers } : {}),
      ...(data.draftKey !== undefined ? { draft_key: data.draftKey } : {}),
      ...(data.selectedItemId !== undefined ? { selected_item_id: data.selectedItemId } : {}),
      ...(data.selectedModifierGroupIndex !== undefined ? { selected_modifier_group_index: data.selectedModifierGroupIndex } : {}),
    }
    return h.session
  }),
  clearSession: vi.fn(async () => {
    h.session = { ...h.session!, current_state: 'idle', cart_json: [], contact_json: null, draft_key: null }
    return h.session
  }),
}))
const largeLabel = '🍳'.repeat(300)
const menuId = (i: number) => 'aaaabbbb-cccc-4ddd-8eee-' + (10_000 + i).toString(16).padStart(12, '0')
vi.mock('@/lib/bots/menu', () => ({
  getBotMenu: vi.fn(async () => {
    const firstItem = { id: ids.item, name: 'Pad Kra Pao', price_cents: 1400 }
    const categories = [{ id: ids.category, name: 'Mains', items: [firstItem] }]
    if (h.largeMenu) {
      for (let i = 1; i <= 9; i++) {
        categories.push({ id: menuId(i), name: `Category ${i}`, items: [{ ...firstItem, id: menuId(i + 100) }] })
        categories[0].items.push({ id: menuId(i + 20), name: `Item ${i} ${largeLabel}`, price_cents: 1400 })
      }
    }
    return categories
  }),
  getBotItemWithModifiers: vi.fn(async () => ({
    id: ids.item, name: 'Pad Kra Pao', price_cents: 1400, is_available: true,
    modifier_groups: [{
      id: ids.group, name: 'Extras', is_required: true, min_selections: 2, max_selections: 2,
      modifiers: [
        { id: ids.sauce, name: 'Sauce', price_delta_cents: 100, is_available: !h.soldOut.has(ids.sauce) },
        { id: ids.spice, name: 'Spicy', price_delta_cents: 200, is_available: !h.soldOut.has(ids.spice) },
        { id: ids.other, name: 'Chillies', price_delta_cents: 300, is_available: !h.soldOut.has(ids.other) },
        ...(h.largeMenu ? Array.from({ length: 9 }, (_, i) => ({ id: menuId(i + 200), name: `Option ${i} ${largeLabel}`, price_delta_cents: 100, is_available: true })) : []),
      ],
    }, {
      id: h.replacedGroup ? menuId(510) : ids.other, name: h.replacedGroup ? 'New extras' : 'Optional',
      is_required: false, min_selections: 0, max_selections: 1,
      modifiers: [{ id: ids.egg, name: 'Fried egg', price_delta_cents: h.addonPrice, is_available: !h.soldOut.has(ids.egg) }],
    }].slice(0, h.groupCount),
  })),
}))

type Outbound = { text: string; reply_markup?: { inline_keyboard?: { text: string; callback_data?: string; url?: string }[][] } }
let update = 0
function webhook(body: unknown, secret = 'fixture_secret-1') {
  const req = new Request('https://stage.example.test/api/bots/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify(body),
  })
  return POST(req as never)
}
function msg(text: string, chat = privateChat, id = ++update) {
  return webhook({ update_id: id, message: { text, chat, from: user } })
}
function click(data: string, id = ++update) {
  return webhook({
    update_id: id,
    callback_query: { id: 'click-' + id, from: user, data, message: { chat: privateChat } },
  })
}
function lastMessage(): Outbound {
  const [url, init] = h.fetch.mock.calls.filter(([request]) => request.endsWith('/sendMessage')).at(-1)!
  expect(url).toBe('https://api.telegram.org/bot12345:fixture-bot/sendMessage')
  return JSON.parse(init.body) as Outbound
}
function button(text: string) {
  const item = lastMessage().reply_markup?.inline_keyboard?.flat().find(entry => entry.text.includes(text))
  expect(item, text).toBeTruthy()
  if (item?.callback_data) expect(Buffer.byteLength(item.callback_data)).toBeLessThanOrEqual(64)
  return item!
}
async function selectDish() {
  await msg('/menu')
  await click(button('Mains').callback_data!)
  await click(button('Pad Kra Pao').callback_data!)
}
async function prepareCart() {
  await selectDish()
  expect(lastMessage().text).toContain('Choose 2')
  expect(lastMessage().reply_markup?.inline_keyboard?.flat().some(entry => entry.text === 'Done')).toBe(false)
  const sauce = button('Sauce').callback_data!
  await click(sauce)
  expect(lastMessage().text).toContain('Selected: 1')
  await click(sauce) // A new update using the previous keyboard is stale.
  expect(lastMessage().text).toContain('Selected: 1')
  await click(button('Spicy').callback_data!)
  await click(button('Chillies').callback_data!)
  expect(lastMessage().text).toContain('Remove a selected option')
  // The last valid keyboard remains usable when the max is reached.
  const lastKeyboard = h.fetch.mock.calls
    .filter(([request, req]) => request.endsWith('/sendMessage') && req.body.includes('Done')).at(-1)!
  const done = (JSON.parse(lastKeyboard[1].body) as Outbound).reply_markup!.inline_keyboard!.flat().find(item => item.text === 'Done')!
  await click(done.callback_data!)
  await click(button('Skip').callback_data!)
  await click(button('View cart').callback_data!)
}

describe('Telegram private pickup webhook', () => {
  beforeEach(() => {
    update = 0
    h.secret = 'fixture_secret-1'
    h.enabled = true
    h.deployed = true
    h.paused = false
    h.ready = true
    h.storeAvailable = true
    h.minutes = null
    h.instructions = null
    h.closed = false
    h.largeMenu = false
    h.groupCount = 2
    h.replacedGroup = false
    h.soldOut.clear()
    h.addonPrice = 250
    h.orders = []
    h.orderFilters.mockClear()
    h.seen.clear()
    h.recovery.clear()
    h.writes.mockClear()
    h.fetch.mockReset().mockResolvedValue(new Response('{"ok":true}'))
    // The client calls response.json() each time; create an independent body.
    h.fetch.mockImplementation(async () => new Response('{"ok":true}'))
    vi.stubGlobal('fetch', h.fetch)
    vi.stubEnv('TELEGRAM_ALLOWED_USER_IDS', '12345')
    vi.stubEnv('TELEGRAM_PICKUP_MODE', undefined)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://database.example.test')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture')
    h.session = {
      id: ids.group, platform: 'telegram', platform_user_id: String(user.id), current_state: 'idle',
      cart_json: [], address_json: null, contact_json: null, selected_item_id: null, selected_modifier_group_index: null,
      draft_modifiers: [], draft_key: null, language: 'en', created_at: '', updated_at: '', last_interaction_at: '',
    }
    h.checkout.mockReset().mockImplementation(async () => {
      h.session = { ...h.session!, current_state: 'awaiting_payment' }
      return fakePay
    })
    h.cancel.mockReset().mockImplementation(async () => {
      h.session = { ...h.session!, current_state: 'viewing_cart', draft_key: null }
      return h.session
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('uses exactly one Telegram API prefix for canonical and legacy tokens', () => {
    expect(telegramApiUrl('setWebhook', '123:fixture')).toBe('https://api.telegram.org/bot123:fixture/setWebhook')
    expect(telegramApiUrl('setWebhook', 'bot123:fixture')).toBe('https://api.telegram.org/bot123:fixture/setWebhook')
    expect(() => telegramApiUrl('setWebhook', 'botbot123:fixture')).toThrow()
  })

  it('fails closed without a valid configured and matching webhook secret', async () => {
    expect((await webhook({ update_id: 1 }, 'wrong')).status).toBe(401)
    h.secret = undefined
    expect((await msg('/start')).status).toBe(503)
    h.secret = 'in valid'
    expect((await msg('/start')).status).toBe(503)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('ignores group chats, unlisted users, and a disabled deployment without sending', async () => {
    expect((await msg('/start', { id: -100, type: 'supergroup' })).status).toBe(200)
    vi.stubEnv('TELEGRAM_ALLOWED_USER_IDS', '')
    expect((await msg('/start')).status).toBe(200)
    vi.stubEnv('TELEGRAM_ALLOWED_USER_IDS', '12345')
    h.deployed = false
    expect((await msg('/start')).status).toBe(200)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Nur Aina 010-000 0000', 'Nur Aina', '+60100000000'],
    ["Li Mei O’Neil +60 (10) 000-0000", 'Li Mei O’Neil', '+60100000000'],
    ['Fixture Buyer\n011 0000 0000', 'Fixture Buyer', '+601100000000'],
    ['Fixture Buyer 2 0100000000', 'Fixture Buyer 2', '+60100000000'],
  ])('accepts formatted pickup contact: %s', async (input, name, phone) => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    expect((await msg(input)).status).toBe(200)
    expect(h.session!.current_state).toBe('confirming_order')
    expect(h.session!.contact_json).toEqual({ name, phone })
    expect(lastMessage().text).toContain('Review your pickup order')
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('bounds typed contact without changing the draft or blocking Commands', async () => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    const originalDraft = h.session!.draft_key
    const ending = ' +60100000000'
    const name = 'Fixture Customer '.repeat(20).slice(0, 256 - ending.length)
    expect((await msg(name + ending + ' ')).status).toBe(200)
    expect(lastMessage().text).toContain('Malaysian mobile')
    expect(h.session!.current_state).toBe('entering_contact')
    expect(h.session!.draft_key).toBe(originalDraft)
    expect(h.session!.contact_json).toBeNull()

    expect((await msg('/STATUS@fixture_bot')).status).toBe(200)
    expect(lastMessage().text).toContain('no recent')
    expect(h.session!.draft_key).toBe(originalDraft)

    expect((await msg(name + ending)).status).toBe(200)
    expect(h.session!.contact_json).toEqual({ name: name.slice(0, 100), phone: '+60100000000' })
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('accepts the sender’s shared contact and re-prompts for a different person’s contact', async () => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    const share = (id: number) => webhook({ update_id: ++update, message: {
      chat: privateChat, from: user,
      contact: { user_id: id, first_name: 'Fixture', last_name: 'Buyer', phone_number: '+60100000000' },
    } })
    expect((await share(user.id + 1)).status).toBe(200)
    expect(h.session!.contact_json).toBeNull()
    expect(lastMessage().text).toContain('Malaysian mobile')
    expect((await share(user.id)).status).toBe(200)
    expect(h.session!.current_state).toBe('confirming_order')
    expect(h.session!.contact_json).toEqual({ name: 'Fixture Buyer', phone: '+60100000000' })
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('persists real UUID modifiers, re-prompts for a phone, and resumes the same checkout without edits', async () => {
    await prepareCart()
    expect(lastMessage().text).toContain('Pad Kra Pao (Sauce, Spicy) ×1 — RM 17.00')
    expect(h.session!.cart_json[0]).toMatchObject({ menuItemId: ids.item, priceCents: 1400, quantity: 1 })
    const inc = button('+ #1').callback_data!
    const checkout = button('Continue to pickup checkout').callback_data!
    await click(checkout)
    expect(lastMessage().text).toContain('Malaysian mobile')
    await msg('John Doe')
    expect(h.session!.current_state).toBe('entering_contact')
    expect(lastMessage().text).toContain('Malaysian mobile')
    await msg(contact)
    expect(lastMessage().text).toContain('Total: RM 17.00')
    expect(h.session!.contact_json).toEqual({ name: 'John Doe', phone: '+60123456789' })
    const confirm = button('Confirm & pay').callback_data!
    await click('pay')
    expect(h.checkout).not.toHaveBeenCalled()
    const eventId = ++update
    await click(confirm, eventId)
    expect(button('Pay now').url).toBe(fakePay.checkoutUrl)
    expect(h.checkout).toHaveBeenCalledTimes(1)
    await click(confirm, eventId)
    expect(h.checkout).toHaveBeenCalledTimes(1)
    await click(inc)
    expect(h.session!.cart_json[0].quantity).toBe(1)
    expect(lastMessage().text).toContain('pending checkout')
    await msg('/pay')
    expect(button('Pay now').url).toBe(fakePay.checkoutUrl)
    expect(h.checkout).toHaveBeenCalledTimes(2)
    await msg('/cancel')
    expect(h.cancel).not.toHaveBeenCalled()
    await click(button('Yes, cancel').callback_data!)
    expect(h.cancel).toHaveBeenCalledTimes(1)
  })

  it('returns a retriable error when sending fails and accepts the redelivered update', async () => {
    h.fetch.mockRejectedValueOnce(new Error('fixture timeout'))
    const event = ++update
    expect((await msg('/start', privateChat, event)).status).toBe(503)
    expect((await msg('/start', privateChat, event)).status).toBe(200)
    expect(lastMessage().text).toContain('Welcome')
  })

  it('keeps an unfinished choice through native commands and a stale repeat tap of the same dish', async () => {
    await msg('/menu')
    await click(button('Mains').callback_data!)
    const dish = button('Pad Kra Pao').callback_data!
    await click(dish)
    await click(button('Sauce').callback_data!)
    const draft = structuredClone(h.session)
    const writes = h.writes.mock.calls.length
    for (const command of ['/menu', '/help', '/status', '/cart', '/start']) {
      expect((await msg(command)).status).toBe(200)
      expect(h.session).toEqual(draft)
    }
    await click(dish)
    expect(lastMessage().text).toContain('Selected: 1')
    expect(h.session).toEqual(draft)
    expect(h.writes.mock.calls.length).toBe(writes)
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('preserves confirm and contact without touching Stripe when a Commands-menu tap is retried', async () => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    await msg(contact)
    const confirm = button('Confirm & pay').callback_data!
    const saved = structuredClone(h.session)
    await msg('/menu')
    await msg('/cart')
    await click(button('Resume selection or checkout').callback_data!)
    expect(button('Confirm & pay').callback_data).toEqual(confirm)
    expect(h.session).toEqual(saved)
    await click(confirm)
    expect(h.checkout).toHaveBeenCalledTimes(1)
    const pending = structuredClone(h.session)
    for (const command of ['/cart', '/menu', '/help', '/start', '/status']) {
      const updateId = ++update
      h.recovery.add(String(updateId))
      expect((await msg(command, privateChat, updateId)).status).toBe(200)
      expect(h.session).toEqual(pending)
      expect(h.checkout).toHaveBeenCalledTimes(1)
    }
    await msg('/cart')
    expect(button('Resume payment').callback_data).toBe('pay')
    expect(lastMessage().text).toContain('RM')
    await click('cancel:stale')
    expect(h.cancel).not.toHaveBeenCalled()
    expect(lastMessage().text).toContain('no longer current')
    await click(button('Cancel pending checkout').callback_data!)
    const cancel = button('Yes, cancel').callback_data!
    await click(cancel)
    await click(cancel)
    expect(h.cancel).toHaveBeenCalledTimes(1)
  })

  it('recovers a saved modifier cart without applying the update again', async () => {
    await prepareCart()
    const saved = structuredClone(h.session!.cart_json)
    const event = ++update
    h.recovery.add(String(event))
    const writes = h.writes.mock.calls.length
    await click('m:stale:done', event)
    expect(h.session!.cart_json).toEqual(saved)
    expect(h.writes.mock.calls.length).toBe(writes)
    expect(lastMessage().text).toContain('update was saved')
  })


  it('uses the canonical displayed order code in payment and status, and shows a ready message without driver wording', async () => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    await msg(contact)
    await click(button('Confirm & pay').callback_data!)
    expect(lastMessage().text).toContain('Pickup order #MK-676')
    expect(lastMessage().text).not.toContain('Estimated preparation')
    h.instructions = 'Collect at the front counter.'
    h.orders = [
      { order_number: 'RAW-1', display_code: 'MK-676', status: 'ready', total_cents: 1400 },
      { order_number: 'RAW-2', display_code: 'MK-675', status: 'delivered', total_cents: 1200 },
      { order_number: 'OLDER', display_code: null, status: 'accepted', total_cents: 1100 },
    ]
    await msg('/status')
    expect(lastMessage().text).toContain('#MK-676 — Ready for pickup (RM 14.00)')
    expect(lastMessage().text).toContain('#MK-675 — Collected (RM 12.00)')
    expect(lastMessage().text).toContain('#OLDER — Accepted (RM 11.00)')
    expect(lastMessage().text).toContain('Collect at the front counter.')
    expect(lastMessage().text).not.toMatch(/RAW-|driver|delivered/i)
    expect(h.orderFilters.mock.calls).toEqual([['bot_session_id', ids.group], ['source', 'telegram'], ['delivery_type', 'self_pickup']])
  })

  it('distinguishes a held order from an unsubmitted cart during a pause', async () => {
    await prepareCart()
    await click(button('Continue to pickup checkout').callback_data!)
    await msg(contact)
    const confirm = button('Confirm & pay').callback_data!
    h.paused = true
    await click(confirm)
    expect(h.checkout).not.toHaveBeenCalled()
    expect(lastMessage().text).toContain('New pickup orders are paused')
    h.paused = false
    await click(confirm)
    expect(h.checkout).toHaveBeenCalledTimes(1)
    h.enabled = false
    await click('confirm:previous-order')
    expect(lastMessage().text).toContain('no longer current')
    expect(h.checkout).toHaveBeenCalledTimes(1)
    await msg('/pay')
    expect(button('Pay now').url).toBe(fakePay.checkoutUrl)
    await msg('/status')
    expect(lastMessage().text).toContain('no recent')
    await msg('/cancel')
    await click(button('Yes, cancel').callback_data!)
    expect(h.cancel).toHaveBeenCalledTimes(1)
    await click(confirm)
    expect(h.checkout).toHaveBeenCalledTimes(2)
  })

  it('allows browsing while closed, and only quotes a valid configured preparation estimate', async () => {
    h.closed = true
    await msg('/menu')
    expect(lastMessage().text).toContain('Ordering reopens at 5 pm')
    await prepareCart()
    h.closed = false
    h.minutes = 25
    h.instructions = 'Collect at the counter.'
    await click(button('Continue to pickup checkout').callback_data!)
    await msg(contact)
    expect(lastMessage().text).toContain('about 25 minutes after payment')
    expect(lastMessage().text).toContain('Collect at the counter.')
    const confirm = button('Confirm & pay').callback_data!
    h.closed = true
    await click(confirm)
    expect(h.checkout).not.toHaveBeenCalled()
    expect(lastMessage().text).toContain('Your cart is saved')
    h.closed = false
    h.minutes = 0
    await msg('review')
    expect(lastMessage().text).not.toContain('Estimated preparation')
    expect(lastMessage().text).toContain('wait for “Ready for pickup”')
    await click(confirm)
    h.closed = true
    h.minutes = 25
    await msg('/pay')
    expect(button('Pay now').url).toBe(fakePay.checkoutUrl)
    expect(lastMessage().text).not.toContain('Estimated preparation')
  })

  async function reachOptionalGroup() {
    await selectDish()
    await click(button('Sauce').callback_data!)
    await click(button('Spicy').callback_data!)
    await click(button('Done').callback_data!)
    expect(lastMessage().text).toContain('Optional')
  }

  it('reopens the remaining group when the saved group was archived', async () => {
    await reachOptionalGroup()
    const oldAdd = button('Skip & add to cart').callback_data!
    h.groupCount = 1
    expect((await click(oldAdd)).status).toBe(200)
    expect(h.session!.cart_json).toHaveLength(0)
    expect(h.session!.selected_modifier_group_index).toBe(0)
    expect(lastMessage().text).toContain('The menu options changed')
    expect(lastMessage().text).toContain('Extras')
    expect(button('Add to cart · RM 17.00').callback_data).not.toBe(oldAdd)
    await click(oldAdd)
    expect(h.session!.cart_json).toHaveLength(0)
    await click(button('Add to cart · RM 17.00').callback_data!)
    expect(h.session!.cart_json[0].modifiers).toHaveLength(2)
  })

  it('redraws without adding when a different group occupies the same index', async () => {
    await reachOptionalGroup()
    const oldAdd = button('Skip & add to cart').callback_data!
    h.replacedGroup = true
    expect((await click(oldAdd)).status).toBe(200)
    expect(lastMessage().text).toContain('New extras')
    expect(h.session!.cart_json).toHaveLength(0)
    expect(button('Skip & add to cart').callback_data).not.toBe(oldAdd)
    await click(button('Skip & add to cart').callback_data!)
    expect(h.session!.cart_json).toHaveLength(1)
  })

  it.each(['sold out', 'price changed'])('requires a new Add tap when a selected paid extra is %s', async change => {
    await reachOptionalGroup()
    await click(button('Fried egg').callback_data!)
    const oldAdd = button('Add to cart · RM 19.50').callback_data!
    if (change === 'sold out') h.soldOut.add(ids.egg)
    else h.addonPrice = 300

    expect((await click(oldAdd)).status).toBe(200)
    expect(h.session!.cart_json).toHaveLength(0)
    expect(h.session!.draft_modifiers!.some(mod => mod.modifierId === ids.egg)).toBe(false)
    expect(lastMessage().text).toContain('was removed')
    expect(lastMessage().text).toContain('Selected: 0')
    expect(JSON.stringify(lastMessage())).not.toContain('RM 19.50')
    await click(oldAdd)
    expect(h.session!.cart_json).toHaveLength(0)
    await click(button('Skip & add to cart · RM 17.00').callback_data!)
    expect(h.session!.cart_json[0].modifiers.map(mod => mod.name)).toEqual(['Sauce', 'Spicy'])
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('redraws an incomplete earlier group when a required selection sells out, even if a reply is retried', async () => {
    await reachOptionalGroup()
    const oldAdd = button('Skip & add to cart').callback_data!
    h.soldOut.add(ids.sauce)
    let dropReply = true
    h.fetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/sendMessage') && dropReply) {
        dropReply = false
        throw new Error('Fixture reply not delivered')
      }
      return new Response('{"ok":true}')
    })
    const eventId = ++update
    expect((await click(oldAdd, eventId)).status).toBe(503)
    expect(h.session!.cart_json).toHaveLength(0)
    expect(h.session!.selected_modifier_group_index).toBe(0)
    expect(h.session!.draft_modifiers!.map(mod => mod.name)).toEqual(['Spicy'])
    h.recovery.add(String(eventId))
    expect((await click(oldAdd, eventId)).status).toBe(200)
    expect(lastMessage().text).toContain('Extras')
    expect(lastMessage().text).toContain('Selected: 1')
    expect(lastMessage().reply_markup!.inline_keyboard!.flat().some(btn => /Done|Add to cart/i.test(btn.text))).toBe(false)
    await click(button('Chillies').callback_data!)
    await click(button('Done').callback_data!)
    await click(button('Skip & add to cart · RM 19.00').callback_data!)
    expect(h.session!.cart_json[0].modifiers.map(mod => mod.name)).toEqual(['Spicy', 'Chillies'])
  })

  it('allows cart line 100, blocks line 101 and lets the customer edit and add again', async () => {
    h.groupCount = 0 // A dish with no modifier groups legitimately shows Add.
    h.session!.cart_json = Array.from({ length: 99 }, () => ({
      menuItemId: ids.item, name: 'Existing item', priceCents: 1400, quantity: 1, modifiers: [],
    }))
    await selectDish()
    await click(button('Add to cart').callback_data!)
    expect(h.session!.cart_json).toHaveLength(100)
    await selectDish()
    const before = h.session!.cart_json
    const writes = h.writes.mock.calls.length
    await click(button('Add to cart').callback_data!)
    expect(h.session!.cart_json).toEqual(before)
    expect(h.writes).toHaveBeenCalledTimes(writes)
    expect(lastMessage().text).toContain('already has 100 lines')
    await click(button('Edit cart (discard unfinished selection)').callback_data!)
    await click(button('Remove #1').callback_data!)
    expect(h.session!.cart_json).toHaveLength(99)
    await selectDish()
    await click(button('Add to cart').callback_data!)
    expect(h.session!.cart_json).toHaveLength(100)
    expect(h.checkout).not.toHaveBeenCalled()
  })

  it('paginates categories, items, cart, and modifier lists with safe buttons', async () => {
    h.largeMenu = true
    await msg('/menu')
    expect(lastMessage().text).toContain('page 1 of 2')
    await click(button('Next').callback_data!)
    expect(lastMessage().text).toContain('page 2 of 2')
    expect(button('Category 9')).toBeTruthy()
    await click(button('Previous').callback_data!)
    await click(button('Mains').callback_data!)
    await click(button('Next').callback_data!)
    expect(button('Item 9').text).toMatch(/RM 14.00/)
    await click(button('Previous').callback_data!)
    await click(button('Pad Kra Pao').callback_data!)
    await click(button('Next').callback_data!)
    expect(lastMessage().text).toContain('page 2 of 2')
    await click(button('Option 8').callback_data!)
    expect(lastMessage().text).toContain('page 2 of 2')
    expect(lastMessage().text).toContain('Selected: 1')
    expect(button('Option 8').text).toContain('✓')
    h.session!.cart_json = Array.from({ length: 18 }, () => ({ menuItemId: ids.item, name: largeLabel, priceCents: 1400, quantity: 1, modifiers: [] }))
    await msg('/cart')
    await click(button('Next').callback_data!)
    expect(lastMessage().text).toContain('page 2 of 3')
    expect(lastMessage().text).toContain('#7 🍳')
    await click(button('Edit cart').callback_data!)
    await click(button('+ #7').callback_data!)
    expect(h.session!.cart_json[6].quantity).toBe(2)
    expect(lastMessage().text).toContain('page 2 of 3')
    for (const [, init] of h.fetch.mock.calls) {
      const outgoing = JSON.parse(init.body)
      expect(outgoing.text?.length ?? 0).toBeLessThanOrEqual(4096)
      for (const key of outgoing.reply_markup?.inline_keyboard?.flat() ?? []) {
        expect(Buffer.byteLength(key.callback_data ?? '')).toBeLessThanOrEqual(64)
        expect(key.text.length).toBeLessThanOrEqual(64)
      }
    }
  })

  it('does not acknowledge an invalid hosted config or temporary readiness or store settings failure', async () => {
    vi.stubEnv('TELEGRAM_PICKUP_MODE', 'staging')
    h.deployed = false
    expect((await msg('/start')).status).toBe(503)
    h.deployed = true
    h.ready = false
    expect((await msg('/start')).status).toBe(503)
    h.ready = true
    h.storeAvailable = false
    expect((await msg('/start')).status).toBe(503)
    expect(h.fetch).not.toHaveBeenCalled()
  })

})
