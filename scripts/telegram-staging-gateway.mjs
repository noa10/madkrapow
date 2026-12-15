import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const WEBHOOK = '/api/bots/telegram/webhook'
const LIMIT = 128 * 1024
const BODY_DEADLINE = 5000
const UPSTREAM_DEADLINE = 25000

function equalSecret(a, b) {
  const incoming = Buffer.from(typeof a === 'string' ? a : '')
  return incoming.length === b.length && timingSafeEqual(incoming, b)
}

function validPort(port, allowZero = false) {
  return Number.isInteger(port) && port >= (allowZero ? 0 : 1024) && port <= 65535
}

function reply(res, status, content = '', type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow',
    Connection: 'close', ...extra,
  })
  res.end(content)
}

function readBounded(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    const done = (error, payload) => {
      clearTimeout(timer)
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('close', onClose)
      if (error) { req.pause(); reject(error) } else resolve(payload)
    }
    const onData = chunk => {
      size += chunk.length
      if (size > LIMIT) done(413)
      else chunks.push(chunk)
    }
    const onEnd = () => done(null, Buffer.concat(chunks, size))
    const onClose = () => done(400)
    const timer = setTimeout(() => done(408), BODY_DEADLINE)
    req.on('data', onData).once('end', onEnd).once('close', onClose)
  })
}

function paymentReturn(back) {
  const info = back
    ? 'Leaving this page does not cancel your order. Return to the test chat to resume or cancel an unpaid checkout.'
    : 'This page does not confirm payment. Return to the test chat to check your order. Do not pay again while payment is being verified.'
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mad Krapow test pickup</title><main><p>Mad Krapow test pickup</p><h1>Return to your order chat</h1><p>' + info + '</p></main></html>'
}

// Never pass an inbound URL, header set, redirect, or upstream reply body through.
export function createStagingGateway({ upstreamPort, secret, publicOrigin }) {
  const url = new URL(publicOrigin)
  if (url.protocol !== 'https:' || url.origin !== publicOrigin || url.port ||
      !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname) ||
      url.hostname.endsWith('.') || /(?:^|\.)madkrapow\.com$/.test(url.hostname) ||
      /(?:^|\.)(?:internal|local|localhost)$/.test(url.hostname)) {
    throw new Error('Invalid Telegram staging ingress origin')
  }
  if (!validPort(upstreamPort) || !/^[A-Za-z0-9_-]{32,256}$/.test(secret ?? '')) {
    throw new Error('Invalid Telegram staging gateway configuration')
  }
  const expected = Buffer.from(secret)
  const upstream = 'http://127.0.0.1:' + upstreamPort + WEBHOOK
  const gateway = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    if (req.headers.host !== url.host) return reply(res, 421)
    // Route on the raw target rather than URL parsing/normalizing escaped paths.
    if (req.url === '/bot-payment/success' || req.url === '/bot-payment/back') {
      if (req.method !== 'GET') return reply(res, 405, '', undefined, { Allow: 'GET' })
      return reply(res, 200, paymentReturn(req.url.endsWith('/back')), 'text/html; charset=utf-8')
    }
    if (req.url !== WEBHOOK) return reply(res, 404)
    if (req.method !== 'POST') return reply(res, 405, '', undefined, { Allow: 'POST' })
    if (!equalSecret(req.headers['x-telegram-bot-api-secret-token'], expected)) return reply(res, 401)
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
        req.headers['content-encoding'] !== undefined) return reply(res, 415)
    const length = req.headers['content-length']
    if (length !== undefined && Number(length) > LIMIT) return reply(res, 413)
    let body
    try { body = await readBounded(req) } catch (status) { return reply(res, status) }
    try {
      const upstreamReply = await fetch(upstream, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_DEADLINE),
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
        body,
      })
      await upstreamReply.body?.cancel()
      if (upstreamReply.ok) return reply(res, 200, '{"ok":true}', 'application/json')
      return reply(res, [400, 401, 413, 415].includes(upstreamReply.status) ? upstreamReply.status : 503)
    } catch {
      return reply(res, 503)
    }
  })
  gateway.on('checkContinue', (_, res) => reply(res, 417))
  gateway.maxHeadersCount = 40
  gateway.maxRequestsPerSocket = 1
  return gateway
}

export function startStagingGateway(config) {
  const { listenPort, upstreamPort } = config
  if (!validPort(listenPort, true) || listenPort === upstreamPort) throw new Error('Invalid gateway listen port')
  // Intentionally no host argument or external target support.
  return createStagingGateway(config).listen(listenPort, '127.0.0.1')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--staging' ||
        process.env.TELEGRAM_PICKUP_MODE !== 'staging' ||
        process.env.TELEGRAM_PICKUP_MAC_STAGING !== 'true' || process.env.VERCEL_ENV !== undefined ||
        !['development','test'].includes(process.env.NODE_ENV) || process.env.VERCEL !== undefined) throw new Error('Staging only')
    if (process.env.TELEGRAM_PICKUP_LOCAL_ORIGIN !== 'http://127.0.0.1:55330' ||
        (process.env.TELEGRAM_GATEWAY_PORT !== undefined && process.env.TELEGRAM_GATEWAY_PORT !== '55331')) throw new Error('Expected exact fixed loopback origin')
    const server = startStagingGateway({
      listenPort: 55331,
      upstreamPort: 55330, publicOrigin: process.env.TELEGRAM_PICKUP_APP_ORIGIN,
      secret: process.env.TELEGRAM_WEBHOOK_SECRET,
    })
    server.on('listening', () => console.log('Telegram staging gateway listening on 127.0.0.1:' + server.address().port))
    server.on('error', () => { console.error('Telegram staging gateway failed to start'); process.exitCode = 1 })
  } catch {
    console.error('Telegram staging gateway refused configuration')
    process.exitCode = 1
  }
}
