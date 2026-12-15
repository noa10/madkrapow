import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { formatPriceCents, sendTelegramMessage, telegramApiUrl, type InlineKeyboardMarkup } from './telegram'
import { telegramClip } from './telegram-ux'

type CatalogueItem = {
  id?: string
  name: string
  price_cents: number
  description?: string | null
  image_url?: string | null
}

type Options = {
  chatId: number
  item: CatalogueItem
  // The current choice prompt (if any). The caller owns all cart/session state.
  details?: string
  text?: string
  markup: InlineKeyboardMarkup
}

const publicPath = /^\/(?:[a-z0-9_.~-]+\/)*[a-z0-9_.~-]+\/?$/i
const publicHost = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i

function parsePublicAsset(value?: string | null): URL | null {
  if (!value || value.length > 2048 || !value.startsWith('https://') ||
      /[\s\\%?#]/.test(value) || /\/\.{1,2}(?=\/|$)/.test(value)) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || url.port || !publicHost.test(url.hostname) ||
        /(?:^|\.)(?:localhost|local|internal|lan|test)$/.test(url.hostname) ||
        !publicPath.test(url.pathname)) return null
    return url
  } catch { return null }
}

/**
 * Accept only an operator-approved HTTPS asset directory. Never fetch an
 * arbitrary database URL from the app server or forward its query credentials.
 * A public Supabase Storage bucket may be used only with an exact bucket prefix.
 * The operator must confirm public reachability, format and <=5 MB asset sizes.
 */
function isDatabaseOrigin(origin: string) {
  try { return process.env.NEXT_PUBLIC_SUPABASE_URL !== undefined && new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin === origin }
  catch { return false }
}

export function approvedCataloguePhoto(value?: string | null, base = process.env.TELEGRAM_CATALOGUE_IMAGE_BASE_URL) {
  const root = parsePublicAsset(base)
  const image = parsePublicAsset(value)
  if (!root || !image || !root.pathname.endsWith('/') ||
      (isDatabaseOrigin(root.origin) && !/^\/storage\/v1\/object\/public\/[a-z0-9_-]+\/.+\/$/i.test(root.pathname)) ||
      image.origin !== root.origin || !image.pathname.startsWith(root.pathname) ||
      !/\.(?:jpe?g|png)$/i.test(image.pathname)) return null
  return image.href
}

export function catalogueItemText(item: CatalogueItem, details?: string) {
  const title = telegramClip(item.name.trim(), 140) + ' · ' + formatPriceCents(item.price_cents)
  const description = item.description?.trim()
  return [title, description ? telegramClip(description, 360) : null,
    details?.trim() ? telegramClip(details.trim(), 440) : null].filter(Boolean).join('\n\n')
}

const maxPhotoBytes = 5_000_000
const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// No caller-supplied path, remote media fetch, or public staging object. The
// staged operator mounts just approved synthetic assets into this directory.
async function privateStagingPhoto(id: string | undefined): Promise<Blob | null> {
  const dir = process.env.TELEGRAM_CATALOGUE_ASSET_DIR
  const mac = process.env.TELEGRAM_PICKUP_MAC_STAGING === 'true' &&
    process.env.VERCEL_ENV === undefined && ['development', 'test'].includes(process.env.NODE_ENV ?? '')
  if (process.env.TELEGRAM_PICKUP_MODE !== 'staging' || (!mac && process.env.VERCEL_ENV !== 'preview') ||
      process.env.TELEGRAM_PICKUP_ACCESS !== 'invite' || !dir || !isAbsolute(dir) ||
      !id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return null
  try {
    const canonical = await realpath(dir)
    if (canonical !== dir || !(await stat(canonical)).isDirectory()) return null
    for (const ext of ['jpg', 'png'] as const) {
      // NOFOLLOW and NONBLOCK keep symlinks/FIFOs out before any read.
      const file = await open(join(canonical, id + '.' + ext), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        .catch(() => null)
      if (!file) continue
      try {
        const meta = await file.stat()
        if (!meta.isFile() || meta.size < 8 || meta.size > maxPhotoBytes) continue
        const content = new Uint8Array(meta.size + 1)
        let size = 0
        while (size < content.length) {
          const { bytesRead } = await file.read(content, size, content.length - size, size)
          if (!bytesRead) break
          size += bytesRead
        }
        if (size !== meta.size) continue
        const valid = ext === 'png' ? pngMagic.every((byte, index) => content[index] === byte)
          : content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff
        if (valid) return new Blob([content.subarray(0, size)], { type: ext === 'png' ? 'image/png' : 'image/jpeg' })
      } finally {
        await file.close()
      }
    }
  } catch { /* A missing or unreadable asset is not an ordering failure. */ }
  return null
}

/**
 * Only fall back after a definite Telegram rejection, not a timeout or
 * uncertain acknowledgement that might already have delivered the photo.
 * Never logs raw provider messages, media URLs, or bot tokens.
 */
export async function sendTelegramCatalogueItem(
  { chatId, item, details, text: override, markup }: Options,
  deps = { send: fetch, sendText: sendTelegramMessage, photoEndpoint: () => telegramApiUrl('sendPhoto') },
) {
  const text = override?.trim() ? telegramClip(override.trim(), 4096) : catalogueItemText(item, details)
  const attachment = await privateStagingPhoto(item.id)
  const photo = attachment ? null : approvedCataloguePhoto(item.image_url)
  if (photo || attachment) {
    try {
      const caption = telegramClip(text, 1024)
      const init = { method: 'POST', redirect: 'error' as const, signal: AbortSignal.timeout(6000) }
      let request: RequestInit
      if (attachment) {
        const form = new FormData()
        form.set('chat_id', String(chatId))
        form.set('photo', attachment, attachment.type === 'image/png' ? 'dish.png' : 'dish.jpg')
        form.set('caption', caption)
        form.set('reply_markup', JSON.stringify(markup))
        request = { ...init, body: form }
      } else {
        request = { ...init, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, photo, caption, reply_markup: markup }) }
      }
      const response = await deps.send(deps.photoEndpoint(), request)
      const result = await response.json() as { ok?: boolean; error_code?: number; result?: { message_id?: number } }
      if (response.ok && result.ok === true && Number.isSafeInteger(result.result?.message_id)) return
      if (result.ok !== false || ![400, 413].includes(result.error_code ?? 0) ||
          !(response.ok || response.status === result.error_code)) {
        throw new Error('Telegram photo not acknowledged')
      }
    } catch {
      throw new Error('Telegram photo could not be confirmed')
    }
  }
  await deps.sendText(chatId, text, { reply_markup: markup })
}
