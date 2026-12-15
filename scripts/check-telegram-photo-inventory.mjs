// Offline preflight; this does not publish files or contact a catalogue/provider.
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const maxPhotoBytes = 5_000_000

async function stableRead(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const meta = await handle.stat()
    if (!meta.isFile() || meta.size < 1 || meta.size > limit) throw Error('invalid file')
    const bytes = Buffer.alloc(meta.size + 1)
    let at = 0
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at)
      if (!bytesRead) break
      at += bytesRead
    }
    if (at !== meta.size) throw Error('file changed')
    return bytes.subarray(0, at)
  } finally { await handle.close() }
}

function sizeOK(w, h) {
  return w > 0 && h > 0 && w + h <= 10_000 && Math.max(w, h) <= 20 * Math.min(w, h)
}

function isPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(png) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !sizeOK(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return false
  let hasData = false
  for (let pos = 33; pos + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(pos)
    const next = pos + 12 + length
    if (next > bytes.length) return false
    switch (bytes.toString('ascii', pos + 4, pos + 8)) {
      case 'IDAT': hasData ||= length > 0; break
      case 'IEND': return hasData && length === 0 && next === bytes.length
    }
    pos = next
  }
  return false
}

function isJpeg(bytes) {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false
  let validSize = false
  for (let at = 2; at + 4 < bytes.length;) {
    if (bytes[at++] !== 0xff) return false
    while (bytes[at] === 0xff) at++
    const marker = bytes[at++]
    if (at + 2 > bytes.length) return false
    const length = bytes.readUInt16BE(at)
    const next = at + length
    if (length < 2 || next > bytes.length - 2) return false
    if (marker === 0xda) return validSize && length >= 6 && next < bytes.length - 2
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return false
      validSize = sizeOK(bytes.readUInt16BE(at + 3), bytes.readUInt16BE(at + 5))
      if (!validSize) return false
    }
    at = next
  }
  return false
}

async function assetStatus(path, ext) {
  try {
    const bytes = await stableRead(path, maxPhotoBytes)
    return (ext === 'png' ? isPng(bytes) : isJpeg(bytes)) ? 'valid' : 'invalid'
  } catch (error) { return error?.code === 'ENOENT' ? 'missing' : 'invalid' }
}

export async function checkPhotoInventory(manifestPath, assetDirectory) {
  const result = { ok: false, rows: 0, ready: 0, invalidRows: 0, duplicateRows: 0,
    soldOutRows: 0, missingAssets: 0, invalidAssets: 0, missingItemIds: [] }
  const failed = new Set()
  try {
    if (!isAbsolute(manifestPath ?? '') || !isAbsolute(assetDirectory ?? '') ||
        await realpath(assetDirectory) !== assetDirectory || !(await stat(assetDirectory)).isDirectory()) return result
    const rows = JSON.parse((await stableRead(manifestPath, 2_000_000)).toString('utf8'))
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 10_000) return result
    result.rows = rows.length
    const seen = new Set()
    const repeated = new Set()
    for (const item of rows) {
      if (typeof item?.id !== 'string' || !uuid.test(item.id)) continue
      if (seen.has(item.id)) repeated.add(item.id)
      seen.add(item.id)
    }
    for (const item of rows) {
      const id = typeof item?.id === 'string' && uuid.test(item.id) ? item.id : null
      if (!id || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 200 ||
          !Number.isSafeInteger(item.price_cents) || item.price_cents <= 0 || item.price_cents > 99_999_999 ||
          typeof item.is_available !== 'boolean') {
        result.invalidRows++
        if (id) failed.add(id)
      } else if (repeated.has(id)) {
        result.duplicateRows++
        failed.add(id)
      } else if (!item.is_available) {
        result.soldOutRows++
        failed.add(id)
      } else {
        const [jpg, pngResult] = await Promise.all(['jpg','png'].map(ext => assetStatus(join(assetDirectory, id + '.' + ext), ext)))
        if (jpg === 'missing' && pngResult === 'missing') {
          result.missingAssets++
          failed.add(id)
        } else if ((jpg === 'valid' && pngResult === 'missing') || (pngResult === 'valid' && jpg === 'missing')) {
          result.ready++
        } else {
          result.invalidAssets++
          failed.add(id)
        }
      }
    }
    result.missingItemIds = [...failed].sort()
    result.ok = result.ready === result.rows
  } catch { /* Intentionally redact manifest details and local paths. */ }
  return result
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [manifest, directory] = process.argv.length === 4 ? process.argv.slice(2) : []
  const result = await checkPhotoInventory(manifest, directory)
  console.log(JSON.stringify(result))
  if (!result.ok) process.exitCode = 1
}
