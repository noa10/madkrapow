// Opt-in: RUN_POS_JOURNEY=1 npm test -- scripts/pos-offline-journey.test.mjs
// Add RUN_MERCHANT_JOURNEY=1 to also exercise three separate Flutter processes.
// This runs Chromium with its own fresh profile and uses only loopback sockets,
// an in-memory PostgreSQL instance and a byte-capturing TCP printer. No real
// Supabase keys, merchant data, printers or internet connections are used.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'
import { startBridge } from './print-bridge/print-bridge.mjs'

const requireRole = vi.hoisted(() => vi.fn())
vi.mock('@/lib/admin/require-role', () => ({ requireRole }))
import { POST } from '@/app/api/pos/orders/route'

const staffId = '99999999-9999-4999-8999-999999999999'
const dishId = '11111111-1111-4111-8111-111111111111'
const clients = [
  ...(process.env.RUN_POS_JOURNEY === '1' ? ['browser'] : []),
  ...(process.env.RUN_MERCHANT_JOURNEY === '1' ? ['merchant'] : []),
]
const loopback = '127.0.0.1'

// Run the actual web outbox, not a JS reimplementation of its retry behavior.
// Only auth and the connectivity flag are provided by this tiny register host.
async function bundleRegister() {
  const { build } = await import('vite')
  const web = createRequire(resolve('apps/web/package.json'))
  const entry = 'virtual:cash-register'
  const code = [
    "import { createElement, useEffect, useState } from 'react'",
    "import { createRoot } from 'react-dom/client'",
    "import { usePosOutbox } from '@/app/pos/hooks/usePosOutbox'",
    'function Register() {',
    '  const [online, setOnline] = useState(false)',
    '  const queue = usePosOutbox(' + JSON.stringify(staffId) + ', online)',
    '  useEffect(() => { window.queue = queue; window.reconnect = () => setOnline(true) }, [queue])',
    '  return null',
    '}',
    'createRoot(document.getElementById("app")).render(createElement(Register))',
  ].join('\n')
  const result = await build({
    configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    resolve: { alias: {
      '@': resolve('apps/web/src'),
      'react-dom/client': web.resolve('react-dom/client'),
    } },
    build: { write: false, minify: false, rollupOptions: { input: entry } },
    plugins: [{
      name: 'offline-cash-test-register',
      resolveId(id) { if (id === entry) return '\0' + entry },
      load(id) { if (id === '\0' + entry) return code },
    }],
  })
  return result.output.find((output) => output.isEntry).code
}

async function initDatabase(db) {
  await db.exec(await readFile('scripts/fixtures/offline-pos-minimal.sql', 'utf8'))
  for (const name of [
    '20261202090000_print_jobs',
    '20261202093000_print_job_retry',
    '20261206100000_print_job_metrics',
    '20261206220000_print_jobs_remove_legacy_marker',
    '20261212160000_pos_include_cutlery',
    '20261213181000_pos_idempotency',
    '20261213182000_pos_payment_date_reports',
    '20261213183000_guard_uncertain_print_jobs',
  ]) {
    await db.exec(await readFile('supabase/migrations/' + name + '.sql', 'utf8'))
  }
  requireRole.mockResolvedValue({
    user: { id: staffId },
    supabase: {
      async rpc(name, args) {
        if (name !== 'create_pos_order_once') throw new Error('Non-idempotent API fallback')
        const { rows } = await db.query(
          'SELECT public.create_pos_order_once($1, $2::jsonb, $3::jsonb) AS result',
          [args.p_actor_id, JSON.stringify(args.p_order), JSON.stringify(args.p_items)],
        )
        return { data: rows[0].result, error: null }
      },
    },
  })
}

async function runCashJourney(client) {
  const tmp = await mkdtemp(join(tmpdir(), 'madkrapow-pos-test-'))
  const db = new PGlite()
  const received = []
  const attempts = []
  const errors = []
  const cleanups = []
  let context
  try {
    await initDatabase(db)
    const register = client === 'browser' ? await bundleRegister() : ''
    const printer = net.createServer({ allowHalfOpen: true }, (socket) => {
      const chunks = []
      socket.on('data', (chunk) => chunks.push(chunk))
      socket.on('end', () => {
        received.push(Buffer.concat(chunks).toString('ascii'))
        socket.end()
      })
    })
    printer.listen(0, loopback)
    await once(printer, 'listening')
    cleanups.push(() => new Promise((done) => printer.close(done)))

    // Simulate a WAN outage without severing the printer's local network.
    let wan = false
    const app = http.createServer(async (req, res) => {
      try {
        if (req.url === '/register.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript' })
          return res.end(register)
        }
        if (req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html' })
          return res.end('<!doctype html><div id="app"></div><script type="module" src="/register.js"></script>')
        }
        if (req.url !== '/api/pos/orders' || req.method !== 'POST') {
          res.writeHead(404)
          return res.end()
        }
        if (!wan) return res.destroy()
        const data = []
        for await (const chunk of req) data.push(chunk)
        const body = Buffer.concat(data).toString()
        const result = await POST(new NextRequest(url + req.url, {
          method: 'POST', body, headers: { 'Content-Type': 'application/json' },
        }))
        const response = await result.json()
        attempts.push({ body: JSON.parse(body), response, status: result.status })
        if (attempts.length === 1) {
          // PostgreSQL has committed, but the register cannot know that.
          wan = false
          return res.destroy()
        }
        res.writeHead(result.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(response))
      } catch (error) {
        errors.push(error)
        res.destroy()
      }
    })
    app.listen(0, loopback)
    await once(app, 'listening')
    const url = 'http://' + loopback + ':' + app.address().port
    cleanups.push(() => new Promise((done) => app.close(done)))

    // A past tender at 00:15 MYT must not appear on its UTC/upload day.
    const clock = new Date(Date.now() - 48 * 3600_000)
    clock.setUTCHours(16, 15, 0, 0)
    const startedAt = clock.toISOString()
    const localDay = new Date(+clock + 8 * 3600_000).toISOString().slice(0, 10)
    const key = randomUUID()

    if (client === 'merchant') {
      const run = promisify(execFile)
      for (const phase of ['offline', 'lost-ack', 'recover']) {
        wan = phase !== 'offline'
        if (phase === 'recover') {
          await db.exec('UPDATE public.menu_items SET is_available = false, price_cents = 9876')
        }
        await run('flutter', [
          'test', '--no-pub', '--reporter', 'expanded',
          'test/features/pos/data/offline_pos_loopback_test.dart',
        ], {
          cwd: resolve('apps/merchant'),
          timeout: 45_000,
          env: {
            ...process.env,
            POS_PROBE_PHASE: phase,
            POS_PROBE_TMP: join(tmp, 'madkrapow-pos-test-hive'),
            POS_PROBE_UUID: key,
            POS_PROBE_SOLD_AT: startedAt,
            POS_PROBE_HTTP: String(app.address().port),
            POS_PROBE_TCP: String(printer.address().port),
          },
        }).catch((error) => {
          throw new Error('Flutter probe ' + phase + ': ' + (error.stdout || error.message), { cause: error })
        })
        expect(received).toHaveLength(2)
        expect(received.join(' ')).toContain('CASH RECEIPT')
        expect(received.join(' ')).toContain('KITCHEN DOCKET')
        expect(attempts).toHaveLength(['offline', 'lost-ack', 'recover'].indexOf(phase))
      }
    } else {
      const { chromium } = await import('playwright')
      const offlinePrintToken = randomUUID()
      const bridge = startBridge({
        appUrl: url, bridgeSecret: randomUUID(), bridgeToken: randomUUID(),
        bridgePort: 0, bridgeHost: loopback, autoPrint: false,
        printerHost: loopback, printerPort: printer.address().port,
        offlinePrintToken, offlineSpoolDir: join(tmp, 'spool'),
      }, {
        fetchImpl: () => { throw new Error('Cloud printing must not run') },
        log: () => {}, logError: () => {},
      })
      await once(bridge.server, 'listening')
      const bridgeUrl = 'http://' + loopback + ':' + bridge.server.address().port
      cleanups.push(bridge.stopBridge)
      async function boot() {
        if (context) await context.close()
        context = await chromium.launchPersistentContext(join(tmp, 'profile'), {
          headless: true, args: ['--disable-background-networking'],
        })
        await context.route('**/*', (route) =>
          [url, bridgeUrl].includes(new URL(route.request().url()).origin)
            ? route.continue() : route.abort())
        const page = context.pages()[0]
        page.setDefaultTimeout(8_000)
        page.on('pageerror', (error) => errors.push(error.stack))
        await page.addInitScript(({ bridgeUrl, token }) => {
          localStorage.setItem('mk-pos-offline-printer-v1', JSON.stringify({ url: bridgeUrl, token }))
        }, { bridgeUrl, token: offlinePrintToken })
        await page.goto(url)
        await page.waitForFunction(() => Boolean(window.queue)).catch((cause) => {
          throw new Error('Register could not start: ' + errors.join('; '), { cause })
        })
        return page
      }
      const draft = {
        id: key, staffId, startedAt, status: 'awaiting_cash',
        draft: {
          idempotency_key: key, expected_total_cents: 1250, include_cutlery: true,
          payment_method: 'cash', order_type: 'take_away', customer_name: 'Walk-in',
          notes: 'Pack separately',
          items: [{ menu_item_id: dishId, quantity: 1, modifier_ids: [] }],
        },
        jobs: [],
        lines: [{ name: 'Synthetic Rice Bowl', quantity: 1, unit_price_cents: 1250, modifiers: [] }],
      }
      let page = await boot()
      await page.evaluate((sale) => window.queue.prepare(sale), draft)
      await page.evaluate((sale) => window.queue.confirm(sale, sale.startedAt), draft)
      await page.waitForFunction(() => window.queue.sales[0]?.jobs.length === 2
        && window.queue.sales[0].jobs.every((job) => job.state === 'sent'))
      expect(received).toHaveLength(2)
      expect(received.join(' ')).toContain('OFFLINE CASH RECEIPT')
      expect(received.join(' ')).toContain('OFFLINE KITCHEN DOCKET')
      expect(attempts).toHaveLength(0)

      page = await boot()
      await page.waitForFunction(() => window.queue.sales[0]?.status === 'pending')
      wan = true
      await page.evaluate(() => window.reconnect())
      await page.waitForFunction(() => Boolean(window.queue.problem))

      // Restart again before any successful acknowledgement. The saved body
      // must win over subsequent catalogue changes. The bridge must stay quiet.
      await db.exec('UPDATE public.menu_items SET is_available = false, price_cents = 9876')
      page = await boot()
      await page.waitForFunction(() => window.queue.sales[0]?.status === 'pending')
      wan = true
      await page.evaluate(() => window.reconnect())
      await page.waitForFunction(() => window.queue.sales[0]?.status === 'synced')
    }
    expect(attempts).toHaveLength(2)
    expect(attempts[0].status).toBe(201)
    expect(attempts[0].body.idempotency_key).toBe(key)
    expect(attempts[0].body.notes).toBe('Pack separately')
    expect(attempts[1]).toEqual(attempts[0])
    expect(received).toHaveLength(2)
    for (const ticket of received) expect(ticket).toContain('Pack separately')
    expect((await db.query('SELECT notes FROM public.orders')).rows).toEqual([{ notes: 'Pack separately' }])
    expect(errors).toEqual([])
    const { rows } = await db.query(`
      SELECT o.report_payment_method AS method, o.report_amount_cents::int AS cents,
        (o.report_paid_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date::text AS day,
        (SELECT count(*)::int FROM public.orders) AS orders,
        (SELECT count(*)::int FROM public.payments) AS payments,
        (SELECT count(*)::int FROM public.print_jobs) AS server_jobs
      FROM public.sales_report_paid_orders o
    `)
    expect(rows).toEqual([{ method: 'cash', cents: 1250, day: localDay, orders: 1, payments: 1, server_jobs: 0 }])
  } finally {
    await context?.close()
    for (const cleanup of cleanups.reverse()) await cleanup()
    await db.close()
    await rm(tmp, { recursive: true, force: true })
  }
}

it.runIf(clients.length > 0).each(clients.length ? clients : ['browser'])(
  '%s: cash offline, local prints, two restarts and a lost database acknowledgement',
  runCashJourney,
  160_000,
)
