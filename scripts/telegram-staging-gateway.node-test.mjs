// Run directly: node --test scripts/telegram-staging-gateway.node-test.mjs
import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createStagingGateway, startStagingGateway } from './telegram-staging-gateway.mjs'

const secret = 'test_gateway_only_' + 't'.repeat(32)
const path = '/api/bots/telegram/webhook'
const publicOrigin = 'https://stage-gateway.invalid'
const host = new URL(publicOrigin).host
const request = (url, options = {}) => new Promise((resolve, reject) => {
  const headers = { host, ...options.headers }
  if (typeof options.body === 'string') headers['Content-Length'] = Buffer.byteLength(options.body)
  const req = httpRequest(url, { method: options.method ?? 'GET', headers }, async res => {
    try {
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers }))
    } catch (error) { reject(error) }
  })
  req.on('error', reject)
  if (Array.isArray(options.body)) options.body.forEach(part => req.write(part))
  req.end(typeof options.body === 'string' ? options.body : undefined)
})
const calls = []
let gateway, upstream, base, upstreamMode
const send = (options = {}) => request(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
  body: '{"update_id":1}', ...options,
})

before(async () => {
  upstream = createServer(async (req, res) => {
    const chunks = []
    for await (const b of req) chunks.push(b)
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() })
    const status = upstreamMode ?? 200
    res.writeHead(status, {
      'Content-Type': 'application/json', 'Set-Cookie': 'staging-example=1',
      ...(status === 302 ? { Location: 'http://127.0.0.1:' + upstream.address().port + '/private' } : {}),
    })
    res.end('{"privateResponse":true}')
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  gateway = startStagingGateway({ listenPort: 0, upstreamPort: upstream.address().port, secret, publicOrigin })
  await once(gateway, 'listening')
  assert.equal(gateway.address().address, '127.0.0.1')
  base = 'http://127.0.0.1:' + gateway.address().port
})

after(async () => {
  for (const instance of [gateway, upstream]) {
    if (instance?.listening) await new Promise((done) => instance.close(done))
  }
})

test('accepts only configured gateways and binds loopback', () => {
  assert.throws(() => createStagingGateway({ upstreamPort: 0, secret, publicOrigin }))
  assert.throws(() => createStagingGateway({ upstreamPort: 4100, secret: 'short', publicOrigin }))
  assert.throws(() => startStagingGateway({ listenPort: 4100, upstreamPort: 4100, secret, publicOrigin }))
})

test('only signed Stripe sandbox forwarding remains outside gateway, and private routes are absent', async () => {
  const before = calls.length
  for (const [pathname, method] of [
    ['/', 'GET'], ['/admin', 'GET'], ['/api/admin/orders', 'GET'],
    ['/api/cron/telegram-pickup/health', 'POST'], ['/rest/v1/orders', 'GET'],
    ['/api/webhooks/stripe', 'POST'], ['/uploads/menu.jpg', 'GET'],
    ['/bot-payment/success?session_id=test', 'GET'], [path + '?test=1', 'POST'],
  ]) assert.equal((await request(base + pathname, { method })).status, 404, pathname)
  assert.equal((await request(base + path)).status, 405)
  assert.equal((await request(base + '/bot-payment/back', { method: 'POST' })).status, 405)
  assert.equal(calls.length, before)
})

test('fails closed when ingress sends the wrong or default localhost Host', async () => {
  const before = calls.length
  assert.equal((await fetch(base + '/bot-payment/success')).status, 421)
  assert.equal((await request(base + '/bot-payment/success', { headers: { host: 'other.invalid' } })).status, 421)
  assert.equal(calls.length, before)
})

test('both public return pages are static, non-caching and not authoritative', async () => {
  const before = calls.length
  for (const suffix of ['success', 'back']) {
    const res = await request(base + '/bot-payment/' + suffix)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/)
    assert.match(await res.text(), suffix === 'success' ? /does not confirm payment/ : /does not cancel/)
  }
  assert.equal(calls.length, before)
})

test('authenticated exact Telegram POST forwards only body and two intentional headers', async () => {
  const before = calls.length
  const res = await send({ headers: {
    'Content-Type': 'application/json; charset=utf-8', 'X-Telegram-Bot-Api-Secret-Token': secret,
    Cookie: 'private-example=1', Authorization: 'Bearer example', 'X-Forwarded-Host': 'example.invalid',
  } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(res.headers.get('set-cookie'), null)
  assert.equal(calls.length, before + 1)
  const c = calls.at(-1)
  assert.equal(c.url, path)
  assert.equal(c.method, 'POST')
  assert.equal(c.body, '{"update_id":1}')
  assert.equal(c.headers['x-telegram-bot-api-secret-token'], secret)
  for (const name of ['cookie', 'authorization', 'x-forwarded-host']) assert.equal(c.headers[name], undefined)
})

test('missing/wrong secret, incorrect media type and oversized update never reach upstream', async () => {
  const before = calls.length
  assert.equal((await send({ headers: { 'Content-Type': 'application/json' } })).status, 401)
  assert.equal((await send({ headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong' } })).status, 401)
  assert.equal((await send({ headers: { 'Content-Type': 'text/plain', 'X-Telegram-Bot-Api-Secret-Token': secret } })).status, 415)
  assert.equal((await send({ body: 'x'.repeat(128 * 1024 + 1) })).status, 413)
  assert.equal((await send({
    body: ['x'.repeat(70 * 1024), 'x'.repeat(70 * 1024)],
  })).status, 413)
  assert.equal(calls.length, before)
})

test('upstream redirects are not followed; private headers and responses never surface', async () => {
  const before = calls.length
  upstreamMode = 302
  try {
    const res = await send()
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('location'), null)
    assert.equal(await res.text(), '')
    assert.equal(calls.length, before + 1)
  } finally { upstreamMode = undefined }
})

test('upstream retryable failure returns sanitized 503', async () => {
  upstreamMode = 500
  try { assert.equal((await send()).status, 503) } finally { upstreamMode = undefined }
})
