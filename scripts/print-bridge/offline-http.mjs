import { timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { makeOfflineSpool, offlineJobId, OfflineInputError, offlinePrintBytes } from './offline-spool.mjs'

const MAX_BYTES = 64 * 1024
export const UNCERTAIN_PREFIX = 'PRINT_OUTCOME_UNCERTAIN:'

export function isPrivateBridgeHost(host) {
  if (!isIPv4(host)) return false
  const [a, b] = host.split('.').map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function isLoopbackBridgeHost(host) {
  return isIPv4(host) && host.startsWith('127.')
}

function normalizeOrigin(input) {
  try {
    const parsed = new URL(input)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null
  } catch { return null }
}

export function bridgeOriginAllowed(config, origin) {
  if (!origin) return true // non-browser callers still need the bearer
  return [config.appUrl, ...(config.bridgeAllowedOrigins ?? [])]
    .map(normalizeOrigin).filter(Boolean).includes(origin)
}

export function bridgeTokenMatches(token, header) {
  if (typeof token !== 'string' || typeof header !== 'string') return false
  const expected = Buffer.from(`Bearer ${token}`)
  const supplied = Buffer.from(header)
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let tooLarge = false
    let used = 0
    const chunks = []
    req.on('data', (chunk) => {
      used += chunk.length
      if (used > MAX_BYTES) {
        tooLarge = true
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        const err = new Error('Print job is too large')
        err.statusCode = 413
        reject(err)
        return
      }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new OfflineInputError('Invalid JSON')) }
    })
    req.on('error', reject)
    req.on('aborted', () => reject(new OfflineInputError('Request interrupted')))
  })
}

export function makeOfflineHttp(config, sendToPrinter) {
  const token = config.offlinePrintToken
  if (config.offlineSpoolDir && (
    typeof token !== 'string' || token.length < 16 || token === config.bridgeToken || token === config.bridgeSecret
  )) {
    throw new Error('Offline printing requires a separate, private OFFLINE_PRINT_TOKEN of at least 16 characters')
  }
  const spool = config.offlineSpoolDir ? makeOfflineSpool(config.offlineSpoolDir) : null
  return async (req, res, url) => {
    const origin = req.headers.origin
    const trusted = bridgeOriginAllowed(config, origin)
    const cors = {
      ...(trusted && origin ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Private-Network': 'true',
      } : {}),
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    }
    const send = (code, data = null) => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors })
      res.end(data === null ? undefined : JSON.stringify(data))
    }
    if (!trusted) return send(403, { error: 'Origin not allowed' })
    if (!spool) return send(503, { error: 'Offline printing is not configured on this bridge' })
    if (req.method === 'OPTIONS') return send(204)
    if (!bridgeTokenMatches(token, req.headers.authorization)) {
      return send(401, { error: 'Invalid bridge token' })
    }
    try {
      if (req.method === 'GET' && url.pathname === '/offline-print/status') {
        const tx = url.searchParams.get('transaction_id')
        const type = url.searchParams.get('type')
        if (!offlineJobId(tx, type)) return send(400, { error: 'Invalid print job identity' })
        const job = spool.status(tx, type, url.searchParams.get('recovery_id'))
        if (!job) return send(404, { error: 'No print job recorded' })
        return send(200, { ok: job.status === 'sent', ...job })
      }
      if (req.method !== 'POST' || url.pathname !== '/offline-print') return send(405, { error: 'Method not allowed' })
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
        return send(415, { error: 'Expected application/json' })
      }
      const body = await readBody(req)
      const task = spool.start(body)
      if (task.kind === 'existing') return send(200, { ok: task.job.status === 'sent', ...task.job, duplicate: true })
      if (task.kind === 'conflict') return send(409, { error: 'This print identity already belongs to a different sale snapshot' })
      if (task.kind === 'missing') return send(409, { error: 'No original print job is recorded' })
      if (task.kind === 'limit') return send(409, { error: 'Reprint limit reached; check the printer and sales log' })
      let status
      let bytes
      try { bytes = offlinePrintBytes(task.snapshot, config) }
      catch { status = 'failed' } // not sent to the device
      if (bytes) {
        try {
          await sendToPrinter(bytes)
          status = 'sent'
        } catch (error) { status = error?.mayHavePrinted === false ? 'failed' : 'uncertain' }
      }
      const job = task.finish(status)
      return send(200, { ok: status === 'sent', ...job })
    } catch (error) {
      if (error instanceof OfflineInputError) return send(400, { error: error.message })
      if (error.statusCode === 413) return send(413, { error: error.message })
      // May have failed recording the result after successful socket writes.
      return send(503, { error: 'Local print record could not be confirmed. Check the receipt before requesting a reprint.' })
    }
  }
}
