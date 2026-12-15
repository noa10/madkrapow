import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvedCataloguePhoto, catalogueItemText, sendTelegramCatalogueItem } from '../telegram-catalogue'

vi.mock('../telegram', () => ({
  formatPriceCents: (cents: number) => 'RM' + (cents / 100).toFixed(2),
  sendTelegramMessage: vi.fn(),
  telegramApiUrl: vi.fn(),
}))

const root = 'https://menu.example.com/catalogue/'
const image = root + 'rice.jpg'
const item = { name: 'Krapow rice', description: 'Basil and rice', price_cents: 1200, image_url: image }
const markup = { inline_keyboard: [[{ text: 'Add to cart', callback_data: 'm:draft:done' }]] }
const args = { chatId: 99, item, details: 'Choose an egg', markup }
const answer = (body: unknown, status = 200) => Response.json(body, { status })
const dependencies = (response = answer({ ok: true, result: { message_id: 123 } })) => ({
  send: vi.fn<typeof fetch>().mockImplementation(async () => response.clone()),
  sendText: vi.fn().mockResolvedValue(undefined),
  photoEndpoint: () => 'https://telegram.invalid/sendPhoto',
})
afterEach(() => vi.unstubAllEnvs())

describe('Telegram catalogue', () => {
  it('pins the origin and exact asset directory, not a path-prefix lookalike', () => {
    expect(approvedCataloguePhoto(image, root)).toBe(image)
    for (const u of [
      'http://menu.example.com/catalogue/rice.jpg',
      'https://elsewhere.example.com/catalogue/rice.jpg',
      'https://menu.example.com/catalogue-old/rice.jpg',
      'https://menu.example.com/catalogue/../rice.jpg',
      'https://menu.example.com/catalogue/%2e%2e/rice.jpg',
      image + '?signedToken=temporary', image + '#image', 'https://alice@menu.example.com/catalogue/rice.jpg',
      root + 'rice.svg', root + 'nested/rice.jpeg/',
    ]) expect(approvedCataloguePhoto(u, root)).toBeNull()
    expect(approvedCataloguePhoto(image, 'https://menu.example.com/')).toBeNull()
    expect(approvedCataloguePhoto('https://127.0.0.1/catalogue/rice.jpg', 'https://127.0.0.1/catalogue/')).toBeNull()
    expect(approvedCataloguePhoto('https://store.local/catalogue/rice.jpg', 'https://store.local/catalogue/')).toBeNull()
  })
  it('permits only an explicitly approved public asset subdirectory on the database origin', () => {
    const origin = 'https://0qabc.supabase.co'
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin)
    const catalog = origin + '/storage/v1/object/public/images/menu-items/'
    expect(approvedCataloguePhoto(catalog + 'rice.jpg', catalog)).toBe(catalog + 'rice.jpg')
    expect(approvedCataloguePhoto(origin + '/rest/v1/rice.jpg', origin + '/rest/v1/')).toBeNull()
    expect(approvedCataloguePhoto(origin + '/storage/v1/object/authenticated/images/menu-items/rice.jpg',
      origin + '/storage/v1/object/authenticated/images/menu-items/')).toBeNull()
  })
  it('preserves name, price and the current choices within the photo caption budget', () => {
    const text = catalogueItemText({ ...item, description: '🍚'.repeat(600) }, 'Mild · Choose one')
    expect(text).toContain('Krapow rice · RM12.00')
    expect(text).toContain('Mild · Choose one')
    expect(text.length).toBeLessThanOrEqual(1024)
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u)
  })
  it('sends the selected dish as one photo with the original choice keyboard', async () => {
    vi.stubEnv('TELEGRAM_CATALOGUE_IMAGE_BASE_URL', root)
    const deps = dependencies()
    await sendTelegramCatalogueItem(args, deps)
    expect(deps.send).toHaveBeenCalledTimes(1)
    const request = deps.send.mock.calls[0][1]
    expect(request?.redirect).toBe('error')
    expect(JSON.parse(String(request?.body))).toEqual({
      chat_id: 99, photo: image, caption: 'Krapow rice · RM12.00\n\nBasil and rice\n\nChoose an egg', reply_markup: markup,
    })
    expect(deps.sendText).not.toHaveBeenCalled()
  })
  it.each([null, 'https://elsewhere.example.com/rice.jpg'])('sends an orderable text card without a usable photo', async photo => {
    vi.stubEnv('TELEGRAM_CATALOGUE_IMAGE_BASE_URL', root)
    const deps = dependencies()
    await sendTelegramCatalogueItem({ ...args, item: { ...item, image_url: photo } }, deps)
    expect(deps.sendText).toHaveBeenCalledWith(99, expect.stringContaining('Choose an egg'), { reply_markup: markup })
    expect(deps.send).not.toHaveBeenCalled()
  })
  it('falls back after Telegram definitively rejects or cannot fetch an image', async () => {
    vi.stubEnv('TELEGRAM_CATALOGUE_IMAGE_BASE_URL', root)
    const deps = dependencies(answer({ ok: false, error_code: 400, description: 'Wrong type of the web page content' }, 400))
    await sendTelegramCatalogueItem(args, deps)
    expect(deps.sendText).toHaveBeenCalledTimes(1)
    expect(deps.send).toHaveBeenCalledTimes(1)
  })
  it('does not issue another message for an uncertain photo acknowledgement', async () => {
    vi.stubEnv('TELEGRAM_CATALOGUE_IMAGE_BASE_URL', root)
    const deps = dependencies()
    deps.send.mockRejectedValue(new Error('request timed out: never expose credentials'))
    await expect(sendTelegramCatalogueItem(args, deps)).rejects.toThrow(/^Telegram photo could not be confirmed$/)
    expect(deps.sendText).not.toHaveBeenCalled()
  })
})

it('uploads a private staged fixture by item UUID without disclosing its path', async () => {
  const { mkdtemp, realpath, rm, symlink, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const dir = await realpath(await mkdtemp(join(process.cwd(), '.telegram-assets-test-')))
  const id = 'abcaf154-d6b3-4c94-9fb7-84d45bc0722c'
  const other = 'abcaf154-d6b3-4c94-9fb7-84d45bc0722d'
  try {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
    await writeFile(join(dir, id + '.png'), png)
    await symlink(join(dir, id + '.png'), join(dir, other + '.png'))
    vi.stubEnv('TELEGRAM_CATALOGUE_ASSET_DIR', dir)
    vi.stubEnv('TELEGRAM_PICKUP_MODE', 'staging')
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('TELEGRAM_PICKUP_ACCESS', 'invite')
    const deps = dependencies()
    const staged = { ...args, item: { ...item, id, image_url: null } }
    await sendTelegramCatalogueItem({ ...staged, text: 'Krapow rice · RM12.00\nPick one option' }, deps)
    const form = deps.send.mock.calls[0][1]?.body as FormData
    expect(form.get('caption')).toContain('Pick one option')
    expect(form.get('photo')).toBeInstanceOf(Blob)
    expect(form.get('reply_markup')).toBe(JSON.stringify(markup))
    const photo = form.get('photo') as File
    expect(photo.name).toBe('dish.png')
    expect(photo.type).toBe('image/png')
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(png)
    await sendTelegramCatalogueItem({ ...staged, item: { ...staged.item, id: other } }, deps)
    await sendTelegramCatalogueItem({ ...staged, item: { ...staged.item, id: '../menu' } }, deps)
    await writeFile(join(dir, id + '.png'), Buffer.alloc(5_000_001))
    await sendTelegramCatalogueItem(staged, deps)
    await writeFile(join(dir, id + '.png'), Buffer.from('not an image'))
    await sendTelegramCatalogueItem(staged, deps)
    vi.stubEnv('TELEGRAM_PICKUP_MODE', 'production')
    await writeFile(join(dir, id + '.png'), png)
    await sendTelegramCatalogueItem(staged, deps)
    expect(deps.send).toHaveBeenCalledTimes(1)
    expect(deps.sendText).toHaveBeenCalledTimes(5)

    vi.stubEnv('TELEGRAM_PICKUP_MODE', 'staging')
    vi.stubEnv('VERCEL_ENV', undefined)
    vi.stubEnv('TELEGRAM_PICKUP_MAC_STAGING', 'true')
    vi.stubEnv('NODE_ENV', 'test')
    await sendTelegramCatalogueItem(staged, deps)
    expect(deps.send).toHaveBeenCalledTimes(2)
    vi.stubEnv('NODE_ENV', 'production')
    await sendTelegramCatalogueItem(staged, deps)
    expect(deps.send).toHaveBeenCalledTimes(2)
    expect(deps.sendText).toHaveBeenCalledTimes(6)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
