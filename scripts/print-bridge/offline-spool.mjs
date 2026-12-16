import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JOB_TYPES = new Set(['receipt', 'kitchen_docket'])
const ORDER_TYPES = new Set(['pickup', 'takeaway', 'dine_in'])
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const money = (value) => Number.isInteger(value) && value >= 0 && value <= 100_000_000
const plain = (value, max) => typeof value === 'string' && value.trim() && value.length <= max

export function offlineJobId(transactionId, type) {
  if (typeof transactionId !== 'string' || !UUID.test(transactionId) || !JOB_TYPES.has(type)) return null
  return `${transactionId.toLowerCase()}:${type}`
}

export class OfflineInputError extends Error {}

export function parseOfflineJob(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OfflineInputError('Invalid print job')
  const { transaction_id, type, occurred_at, order_type, items, total_cents, reprint, recovery_id } = body
  if (!offlineJobId(transaction_id, type) || !ORDER_TYPES.has(order_type) || !money(total_cents)) {
    throw new OfflineInputError('Invalid transaction, job type, order type or total')
  }
  if (typeof occurred_at !== 'string' || !ISO_TIME.test(occurred_at) || !Number.isFinite(Date.parse(occurred_at))) {
    throw new OfflineInputError('Invalid sale date')
  }
  if (!Array.isArray(items) || !items.length || items.length > 100) throw new OfflineInputError('Invalid print items')
  if (body.order_note !== undefined && (typeof body.order_note !== 'string' || body.order_note.length > 500)) {
    throw new OfflineInputError('Invalid order instructions')
  }
  if (body.include_cutlery !== undefined && typeof body.include_cutlery !== 'boolean') {
    throw new OfflineInputError('Invalid cutlery selection')
  }
  const orderNote = body.order_note?.trim()
  if ((reprint !== undefined && typeof reprint !== 'boolean') ||
    (reprint === true && (typeof recovery_id !== 'string' || !UUID.test(recovery_id))) ||
    (reprint !== true && recovery_id !== undefined)) {
    throw new OfflineInputError('An explicit reprint requires a unique recovery_id')
  }
  return {
    transaction_id: transaction_id.toLowerCase(),
    type,
    occurred_at: new Date(occurred_at).toISOString(),
    order_type,
    ...(type === 'kitchen_docket' && body.include_cutlery !== undefined
      ? { include_cutlery: body.include_cutlery } : {}),
    ...(orderNote ? { order_note: orderNote } : {}),
    items: items.map((item) => {
      if (!item || !plain(item.name, 200) || !Number.isInteger(item.quantity) || item.quantity < 1 ||
        item.quantity > 999 || !money(item.unit_price_cents) ||
        (item.modifiers !== undefined && (!Array.isArray(item.modifiers) || item.modifiers.length > 20 ||
          item.modifiers.some((modifier) => !plain(modifier, 150)))) ||
        (item.item_note !== undefined && (typeof item.item_note !== 'string' || item.item_note.length > 500)) ||
        (item.line_total_cents !== undefined && !money(item.line_total_cents))) {
        throw new OfflineInputError('Invalid item, amount or modifiers')
      }
      return {
        name: item.name.trim(),
        quantity: item.quantity,
        unit_price_cents: item.unit_price_cents,
        line_total_cents: item.line_total_cents ?? null,
        modifiers: (item.modifiers ?? []).map((modifier) => modifier.trim()),
        item_note: item.item_note?.trim() || '',
      }
    }),
    total_cents,
    reprint: reprint === true,
    recovery_id: recovery_id?.toLowerCase() ?? null,
  }
}

function digest({ reprint, recovery_id, ...snapshot }) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

function syncDir(dir) {
  // Windows does not expose directory handles for fsync through node:fs.
  if (process.platform === 'win32') return
  const fd = openSync(dir, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function writeSyncFile(path, object) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(object), 'utf8')
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

/**
 * A spool belongs to a single running bridge, on a local disk. No receipt body
 * is retained. Write+sync the send intent BEFORE calling the printer. A crash
 * before the durable result is classified as unknown; never automatically resend.
 */
export function makeOfflineSpool(dir) {
  if (!isAbsolute(dir)) throw new Error('OFFLINE_PRINT_SPOOL_DIR must be an absolute local directory')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const active = new Set()
  const pathOf = (id) => join(dir, `${id.replace(':', '_')}.json`)
  const read = (id) => {
    try {
      const record = JSON.parse(readFileSync(pathOf(id), 'utf8'))
      if (record?.job_id !== id || typeof record?.hash !== 'string' ||
        !Object.hasOwn(record, 'attempts') || !record.attempts || !Object.hasOwn(record.attempts, record.latest)) {
        throw new Error('Invalid local print record')
      }
      return { ...record, attempts: new Map(Object.entries(record.attempts)) }
    } catch (error) {
      if (error.code === 'ENOENT') return null
      // Do not treat unreadable/corrupt files as missing and print again.
      throw error
    }
  }
  const publicJob = (record, attempt = record.latest) => {
    const status = record.attempts.get(attempt)
    return {
      job_id: record.job_id,
      status: status === 'sending' && !active.has(record.job_id) ? 'uncertain' : status,
    }
  }
  const save = (record, isNew = false) => {
    const filename = pathOf(record.job_id)
    // Keep the existing on-disk format so older send intents remain recoverable.
    const stored = { ...record, attempts: Object.fromEntries(record.attempts) }
    if (isNew) writeSyncFile(filename, stored)
    else {
      const staged = join(dir, `.${randomUUID()}.tmp`)
      try {
        writeSyncFile(staged, stored)
        renameSync(staged, filename)
      } finally { rmSync(staged, { force: true }) }
    }
    syncDir(dir)
  }
  return {
    status(transactionId, type, recoveryId = null) {
      if (recoveryId !== null && !UUID.test(recoveryId)) throw new OfflineInputError('Invalid recovery_id')
      const id = offlineJobId(transactionId, type)
      if (!id) return null
      const record = read(id)
      if (!record) return null
      const attempt = recoveryId?.toLowerCase() ?? record.latest
      return record.attempts.has(attempt) ? publicJob(record, attempt) : null
    },
    start(body) {
      const snapshot = parseOfflineJob(body)
      const id = offlineJobId(snapshot.transaction_id, snapshot.type)
      const hash = digest(snapshot)
      const previous = read(id)
      if (previous && previous.hash !== hash) {
        // Older bridges discarded cutlery before hashing. Recognize those jobs
        // without allowing changes to any other field or resending automatically.
        const { include_cutlery, ...legacy } = snapshot
        if (include_cutlery === undefined || previous.hash !== digest(legacy)) return { kind: 'conflict' }
      }
      if (!previous && snapshot.reprint) return { kind: 'missing' }
      if (previous && !snapshot.reprint) return { kind: 'existing', job: publicJob(previous) }
      const attempt = snapshot.reprint ? snapshot.recovery_id : 'original'
      if (previous && previous.attempts.has(attempt)) {
        return { kind: 'existing', job: publicJob(previous, attempt) }
      }
      if (previous && active.has(id)) return { kind: 'existing', job: publicJob(previous) }
      if (previous && previous.attempts.size >= 20) return { kind: 'limit' }
      const record = {
        job_id: id,
        hash,
        latest: attempt,
        attempts: new Map(previous?.attempts).set(attempt, 'sending'),
      }
      save(record, !previous)
      active.add(id)
      return {
        kind: 'new',
        snapshot,
        finish(status) {
          try {
            if (!['sent', 'uncertain', 'failed'].includes(status)) throw new Error('Invalid print result')
            save({ ...record, attempts: new Map(record.attempts).set(attempt, status) })
            return { job_id: id, status }
          } finally { active.delete(id) }
        },
      }
    },
  }
}

const ascii = (value) => String(value).normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^\x20-\x7e]/g, '?')
const wrap = (value, columns) => {
  const text = ascii(value)
  const lines = []
  for (let start = 0; start < text.length; start += columns) lines.push(text.slice(start, start + columns))
  return lines
}

export function offlinePrintBytes(snapshot, { offlineStoreName = 'MAD KRAPOW', offlinePaperColumns = 32, timeZone = 'Asia/Kuala_Lumpur' } = {}) {
  const width = [32, 42, 48].includes(offlinePaperColumns) ? offlinePaperColumns : 32
  const receipt = snapshot.type === 'receipt'
  const lines = [
    ...wrap(offlineStoreName, width),
    receipt ? 'OFFLINE CASH RECEIPT' : 'OFFLINE KITCHEN DOCKET',
    ...(snapshot.reprint ? ['REPRINT - CHECK ORIGINAL'] : []),
    ...wrap(`Sale: ${snapshot.transaction_id}`, width),
    new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'short', timeStyle: 'short' })
      .format(new Date(snapshot.occurred_at)),
    snapshot.order_type.toUpperCase(),
    ...(!receipt && snapshot.include_cutlery !== undefined ? [snapshot.include_cutlery ? 'CUTLERY: YES' : 'CUTLERY: NO'] : []),
    '-'.repeat(width),
    ...snapshot.items.flatMap((item) => [
      ...wrap(`${item.quantity} x ${item.name}`, width),
      ...item.modifiers.flatMap((value) => wrap(`  + ${value}`, width)),
      ...(item.item_note ? wrap(`  Note: ${item.item_note}`, width) : []),
      ...(receipt && item.line_total_cents !== null ? [`  RM ${(item.line_total_cents / 100).toFixed(2)}`] : []),
    ]),
    '-'.repeat(width),
    ...(snapshot.order_note ? [
      'Special instructions:',
      ...snapshot.order_note.split(/\r\n?|\n/).flatMap((line) => wrap(line, width)),
    ] : []),
    ...(receipt ? [`CASH TOTAL: RM ${(snapshot.total_cents / 100).toFixed(2)}`] : []),
    'Cloud sync may be pending',
    '',
    '',
    '',
  ]
  // Only controlled ESC/POS initialize and cut commands; inputs stay printable ASCII.
  return Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.from(lines.join('\n'), 'ascii'), Buffer.from([0x1d, 0x56, 0x42, 0x00])])
}
