import net from 'node:net'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { describe, it, expect, afterEach } from 'vitest'
import { startBridge } from './print-bridge.mjs'
import { makeOfflineSpool } from './offline-spool.mjs'

const order = {
  transaction_id: 'a8b1922d-9c44-4d64-8a55-fcf928fa070d',
  type: 'receipt',
  occurred_at: '2026-12-13T16:10:05Z',
  order_type: 'pickup',
  items: [{ name: 'Test rice', quantity: 1, unit_price_cents: 1250, modifiers: ['Extra egg'] }],
  total_cents: 1400,
}
const token = 'test-only-local-token'
const disposables = []
const waitUntil = async (predicate) => {
  for (let i = 0; i < 40; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const makeDir = () => {
  const dir = mkdtempSync(join(process.cwd(), '.offline-print-test-'))
  disposables.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function bridgeFor(dir, opts = {}, deps = {}) {
  const bridge = startBridge({
    bridgeSecret: 'not-a-real-secret',
    offlinePrintToken: token,
    bridgeToken: 'legacy-public-demo-token',
    appUrl: 'https://pos.example',
    bridgePort: 0,
    offlineSpoolDir: dir,
    autoPrint: false,
    ...opts,
  }, { fetchImpl: () => { throw new Error('No internet') }, log: () => {}, logError: () => {}, ...deps })
  await once(bridge.server, 'listening')
  disposables.push(bridge.stopBridge)
  return { bridge, url: 'http://127.0.0.1:' + bridge.server.address().port }
}
async function post(url, body = order, origin = 'https://pos.example', auth = token) {
  return fetch(url + '/offline-print', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Authorization: 'Bearer ' + auth },
    body: JSON.stringify(body),
  })
}
afterEach(async () => {
  for (const dispose of disposables.splice(0).reverse()) await dispose()
})
describe('authenticated local offline print bridge', () => {
  it('prints cutlery only on kitchen dockets and rejects changed selections', async () => {
    const printed = []
    const { url } = await bridgeFor(makeDir(), {}, { printer: async bytes => { printed.push(Buffer.from(bytes).toString('ascii')) } })
    const ticket = { ...order, type: 'kitchen_docket' }
    expect((await post(url, { ...ticket, include_cutlery: 'false' })).status).toBe(400)
    expect((await post(url, { ...ticket, include_cutlery: true })).status).toBe(200)
    expect((await post(url, { ...ticket, include_cutlery: false })).status).toBe(409)
    expect((await post(url, { ...ticket, transaction_id: 'b8b1922d-9c44-4d64-8a55-fcf928fa070d', include_cutlery: false })).status).toBe(200)
    expect((await post(url, { ...order, include_cutlery: true })).status).toBe(200)
    expect(printed).toHaveLength(3)
    expect(printed[0]).toContain('CUTLERY: YES')
    expect(printed[1]).toContain('CUTLERY: NO')
    expect(printed[2]).not.toContain('CUTLERY')
  })

  it('recognizes a legacy kitchen job when the client retries with cutlery', () => {
    const dir = makeDir()
    const ticket = { ...order, type: 'kitchen_docket' }
    makeOfflineSpool(dir).start(ticket).finish('sent')
    const spool = makeOfflineSpool(dir)
    expect(spool.start({ ...ticket, include_cutlery: true }).kind).toBe('existing')
    expect(spool.start({ ...ticket, include_cutlery: true, total_cents: 1500 }).kind).toBe('conflict')
  })

  it('validates and binds whole-order instructions to the snapshot, keeping note-free tickets compatible', async () => {
    const printed = []
    const { url } = await bridgeFor(makeDir(), {}, { printer: async (bytes) => { printed.push(Buffer.from(bytes).toString('ascii')) } })
    for (const order_note of [true, 'A'.repeat(501)]) {
      expect((await post(url, { ...order, order_note })).status).toBe(400)
    }
    expect((await post(url)).status).toBe(200)
    expect(await (await post(url, { ...order, order_note: '  ' })).json()).toMatchObject({ duplicate: true })
    expect(printed[0]).not.toContain('Special instructions')
    const ticket = { ...order, type: 'kitchen_docket', order_note: 'Pack separately\nSauce on side',
      items: [{ ...order.items[0], item_note: 'Less rice' }] }
    expect((await post(url, ticket)).status).toBe(200)
    expect((await post(url, { ...ticket, order_note: 'Changed' })).status).toBe(409)
    expect(printed).toHaveLength(2)
    expect(printed[1]).toContain('Special instructions:\nPack separately\nSauce on side')
    expect(printed[1]).toContain('Note: Less rice')
    expect(printed[1]).not.toContain('CUTLERY')
  })

  it('sends valid offline receipt and kitchen bytes over loopback TCP, without cloud fetch or duplicate sends', async () => {
    const printed = []
    const printer = net.createServer({ allowHalfOpen: true }, (socket) => {
      const chunks = []
      socket.on('data', (data) => chunks.push(data))
      socket.on('end', () => {
        printed.push(Buffer.concat(chunks))
        socket.end()
      })
    })
    printer.listen(0, '127.0.0.1')
    await once(printer, 'listening')
    disposables.push(() => new Promise((resolve) => printer.close(resolve)))
    const dir = makeDir()
    const a = await bridgeFor(dir, { printerHost: '127.0.0.1', printerPort: printer.address().port })
    expect((await (await post(a.url)).json())).toMatchObject({ ok: true, status: 'sent' })
    expect((await (await post(a.url, { ...order, type: 'kitchen_docket' })).json())).toMatchObject({ ok: true, status: 'sent' })
    await a.bridge.stopBridge()
    const b = await bridgeFor(dir, { printerHost: '127.0.0.1', printerPort: printer.address().port })
    expect((await (await post(b.url)).json())).toMatchObject({ ok: true, status: 'sent', duplicate: true })
    await waitUntil(() => printed.length === 2)
    expect(printed).toHaveLength(2)
    expect(printed[0].toString('ascii')).toContain('OFFLINE CASH RECEIPT')
    expect(printed[0].toString('ascii')).toContain('RM 14.00')
    expect(printed[1].toString('ascii')).toContain('OFFLINE KITCHEN DOCKET')
    const status = await fetch(`${b.url}/offline-print/status?transaction_id=${order.transaction_id}&type=receipt`, { headers: { Authorization: 'Bearer ' + token } })
    expect(await status.json()).toMatchObject({ status: 'sent' })
  })

  it('locks down origin and auth, validates the receipt, and detects payload collisions', async () => {
    const { url } = await bridgeFor(makeDir(), {}, { printer: async () => {} })
    expect((await post(url, order, 'https://bad.example')).status).toBe(403)
    expect((await post(url, order, 'https://pos.example', 'bad')).status).toBe(401)
    expect((await post(url, order, 'https://pos.example', 'legacy-public-demo-token')).status).toBe(401)
    expect((await post(url, { ...order, bytes: 'AA==', items: [] })).status).toBe(400)
    expect((await post(url)).status).toBe(200)
    expect((await post(url, { ...order, total_cents: 2000 })).status).toBe(409)
  })

  it('does not retry uncertain transport outcomes without an explicit stable recovery id', async () => {
    let count = 0
    const { url } = await bridgeFor(makeDir(), {}, { printer: async () => {
      if (++count === 1) throw new Error('possible mid-write failure')
    } })
    expect(await (await post(url)).json()).toMatchObject({ ok: false, status: 'uncertain' })
    expect(await (await post(url)).json()).toMatchObject({ ok: false, status: 'uncertain', duplicate: true })
    expect(count).toBe(1)
    expect((await post(url, { ...order, reprint: true })).status).toBe(400)
    const retry = { ...order, reprint: true, recovery_id: '45d67f32-7100-46be-95a4-8e4935910649' }
    expect(await (await post(url, retry)).json()).toMatchObject({ ok: true, status: 'sent' })
    expect(await (await post(url, retry)).json()).toMatchObject({ ok: true, status: 'sent', duplicate: true })
    expect(count).toBe(2)
  })

  it('does not send again after the bridge process dies after writing to a real loopback socket', async () => {
    const dir = makeDir()
    const bytes = []
    const device = net.createServer((socket) => socket.on('data', (part) => bytes.push(part)))
    device.listen(0, '127.0.0.1')
    await once(device, 'listening')
    disposables.push(() => new Promise((resolve) => device.close(resolve)))
    const bridgeModule = pathToFileURL(join(process.cwd(), 'scripts/print-bridge/print-bridge.mjs')).href
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import net from 'node:net'
      import { startBridge } from ${JSON.stringify(bridgeModule)}
      const bridge = startBridge({
        bridgeSecret: 'synthetic-local-only',
        offlinePrintToken: ${JSON.stringify(token)},
        offlineSpoolDir: ${JSON.stringify(dir)},
        bridgePort: 0,
        autoPrint: false,
      }, {
        log: () => {},
        logError: () => {},
        printer: (data) => new Promise((_resolve, reject) => {
          const connection = net.connect({ host: '127.0.0.1', port: ${device.address().port} }, () => {
            connection.end(data, () => console.log('wrote bytes, waiting before ack'))
          })
          connection.on('error', reject)
        }),
      })
      bridge.server.once('listening', () => console.log(bridge.server.address().port))
    `], { stdio: ['ignore', 'pipe', 'pipe'] })
    const closed = once(child, 'close')
    disposables.push(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed })
    const lines = createInterface({ input: child.stdout })
    const parsed = await once(lines, 'line', { signal: AbortSignal.timeout(4000) })
    const url = 'http://127.0.0.1:' + parsed[0]
    const writeObserved = once(lines, 'line', { signal: AbortSignal.timeout(4000) })
    const interruptedRequest = post(url, order, 'http://localhost:3000').catch((error) => error)
    expect((await writeObserved)[0]).toBe('wrote bytes, waiting before ack')
    await waitUntil(() => bytes.length > 0)
    child.kill('SIGKILL')
    await Promise.all([closed, interruptedRequest])
    expect(Buffer.concat(bytes).toString('ascii')).toContain('OFFLINE CASH RECEIPT')
    const replacementPrinter = async () => { throw new Error('Replacement was not supposed to print') }
    const replacement = await bridgeFor(dir, {}, { printer: replacementPrinter })
    expect(await (await post(replacement.url)).json()).toMatchObject({
      ok: false, status: 'uncertain', duplicate: true
    })
    expect(replacement.bridge.stats().printedCount).toBe(0)
  }, 10_000)

  it('preserves original and explicit reprint statuses across restart without changing the disk format', () => {
    const dir = makeDir()
    const a = makeOfflineSpool(dir)
    const recovery = '45d67f32-7100-46be-95a4-8e4935910649'
    const retry = { ...order, reprint: true, recovery_id: recovery }
    a.start(order).finish('uncertain')
    a.start(retry).finish('sent')
    const stored = JSON.parse(readFileSync(join(dir, `${order.transaction_id}_receipt.json`), 'utf8'))
    expect(stored.attempts).toEqual({ original: 'uncertain', [recovery]: 'sent' })
    const b = makeOfflineSpool(dir)
    expect(b.start(order)).toMatchObject({ kind: 'existing', job: { status: 'sent' } })
    expect(b.start(retry)).toMatchObject({ kind: 'existing', job: { status: 'sent' } })
    expect(b.status(order.transaction_id, 'receipt', recovery)).toMatchObject({ status: 'sent' })
  })

  it('recovers a process interrupted after durable send intent as uncertain, not as a new print', () => {
    const dir = makeDir()
    const a = makeOfflineSpool(dir)
    const started = a.start(order)
    expect(started.kind).toBe('new')
    const b = makeOfflineSpool(dir)
    expect(b.status(order.transaction_id, 'receipt')).toMatchObject({ status: 'uncertain' })
    expect(b.start(order)).toMatchObject({ kind: 'existing', job: { status: 'uncertain' } })
  })
})
