#!/usr/bin/env node
/**
 * Mad Krapow print bridge — runs on the restaurant LAN (POS laptop, mini PC
 * or Raspberry Pi) and relays print jobs to a network thermal printer
 * (raw ESC/POS over TCP 9100). Vercel serverless cannot reach a LAN printer
 * and browsers cannot open raw TCP, so this agent is the delivery path
 * (Hubbo POS prints the same way from its device).
 *
 *   auto-print:  polls {APP_URL}/api/print/jobs/claim every POLL_MS and sends
 *                each claimed job's bytes to the printer (counter + GrabFood
 *                orders). After each print the job is acknowledged so the
 *                server marks it printed; a printer failure acks the job as
 *                failed and the server schedules the retry.
 *   manual:      POST http://127.0.0.1:{BRIDGE_PORT}/print {order_id, type}
 *                from the /pos or admin pages (localhost is exempt from
 *                mixed-content blocking) -> renders via the app API -> prints.
 *
 * Config (env): APP_URL, PRINT_BRIDGE_SECRET, PRINTER_HOST, PRINTER_PORT,
 * BRIDGE_PORT, POLL_MS, BRIDGE_TOKEN (optional: require it on /print),
 * ACTIVE_HOURS / IDLE_POLL_MS / BRIDGE_TIMEZONE (poll slow outside the
 * restaurant's trading hours instead of every POLL_MS around the clock).
 *
 * Run: node scripts/print-bridge/print-bridge.mjs
 */

import net from 'node:net'
import http from 'node:http'

const DEFAULTS = {
  appUrl: 'http://localhost:3000',
  printerHost: '192.168.1.100',
  printerPort: 9100,
  bridgePort: 7420,
  pollMs: 4000,
  printTimeoutMs: 8000,
  // Trading hours, local time: 11:00–15:00 and 17:00–22:00. Outside them the
  // bridge polls at idlePollMs — 24/7 sub-10s polling was the single largest
  // source of Supabase Data API load (~43k no-op requests/day) even while the
  // restaurant was closed.
  activeHours: '11-15,17-22',
  idlePollMs: 60000,
  timeZone: 'Asia/Kuala_Lumpur',
}

/**
 * Parse an ACTIVE_HOURS spec ("11-15,17-22") into half-open [start, end) hour
 * windows. Returns null for a spec that disables scheduling (empty, "all",
 * "off", "always") AND for a malformed one — a typo must never stop printing,
 * so anything unrecognised falls back to polling all day. Windows do not wrap
 * midnight (a shift crossing midnight is written as two windows).
 */
export function parseActiveHours(spec) {
  if (typeof spec !== 'string') return null
  const trimmed = spec.trim()
  if (!trimmed || /^(all|off|always|24\/7)$/i.test(trimmed)) return null
  const windows = []
  for (const part of trimmed.split(',')) {
    const match = /^(\d{1,2})-(\d{1,2})$/.exec(part.trim())
    if (!match) return null
    const start = Number(match[1])
    const end = Number(match[2])
    if (start < 0 || start > 23 || end < 1 || end > 23 || start >= end) return null
    windows.push([start, end])
  }
  return windows.length ? windows : null
}

/** The wall-clock hour (0–23) of `date` in `timeZone`. */
export function hourInTimeZone(date, timeZone) {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(date)
  return Number(formatted)
}

/**
 * Whether `date` falls inside the trading windows. `windows == null` means
 * "no schedule" (poll all day). An invalid timeZone is a configuration error
 * that cannot be recovered per-tick: treat it as active so printing keeps
 * working and the bridge logs the problem at startup.
 */
export function isWithinActiveHours(date, windows, timeZone) {
  if (windows == null) return true
  let hour
  try {
    hour = hourInTimeZone(date, timeZone)
  } catch {
    return true
  }
  return windows.some(([start, end]) => hour >= start && hour < end)
}

/** Delay before the next claim poll: fast inside trading hours, slow outside. */
export function nextPollDelayMs(config, date) {
  const active = isWithinActiveHours(date, config.activeHoursWindows ?? null, config.timeZone)
  if (active) return config.pollMs
  return Math.max(config.idlePollMs ?? config.pollMs, config.pollMs)
}

/**
 * Send raw bytes to the printer. Resolves when the socket drains; rejects on
 * connect errors or timeouts so the caller can report the failure.
 */
export function printBytes(bytes, config, socketFactory = (opts, cb) => net.connect(opts, cb)) {
  return new Promise((resolve, reject) => {
    const socket = socketFactory(
      { host: config.printerHost, port: config.printerPort },
      () => {
        socket.end(Buffer.from(bytes), () => {
          resolve()
        })
      }
    )
    socket.setTimeout(config.printTimeoutMs)
    socket.on('timeout', () => {
      socket.destroy()
      reject(new Error(`printer timeout (${config.printerHost}:${config.printerPort})`))
    })
    socket.on('error', (err) => {
      socket.destroy()
      reject(err)
    })
  })
}

/** Map a claim response into print tasks. */
export function decodeClaimResponse(payload) {
  if (!payload || payload.ok !== true || !Array.isArray(payload.jobs)) return []
  return payload.jobs
    .filter((job) => job && typeof job.bytes === 'string' && job.bytes.length > 0)
    .map((job) => ({
      jobId: job.job_id ?? `${job.order_id}:${job.type}`,
      type: job.type,
      bytes: job.bytes,
      claimToken: typeof job.claim_token === 'string' ? job.claim_token : null,
    }))
}

const PRINT_TYPES = ['kitchen_docket', 'receipt', 'grabfood_ticket']

/**
 * Reduce a claim/job identifier to a strictly-validated, known-shape string
 * before it is ever logged. Job ids come from the app's claim payload, so
 * echoing them verbatim would let a crafted id forge log lines (CWE-117).
 * Anything that does not match the expected `<uuid>:<job-type>` shape (or a
 * plain uuid) is replaced with a constant.
 */
export function safeJobId(value) {
  const str = String(value ?? '')
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::([a-z_]+))?$/i.exec(str)
  if (!match) return '(unrecognised job)'
  const type = match[2]
  return type && PRINT_TYPES.includes(type) ? `${match[1]}:${type}` : match[1]
}

/** Bound the polling fetch so one blackholed connection cannot stall printing. */
const CLAIM_TIMEOUT_MS = 10_000
const ACK_TIMEOUT_MS = 5_000

/**
 * Start the bridge. Returns the running HTTP server and handles for tests.
 * `deps` is injectable: fetchImpl, printer (printBytes), setTimeoutImpl.
 */
export function startBridge(configOverrides = {}, deps = {}) {
  const config = { ...DEFAULTS, ...configOverrides }
  const fetchImpl = deps.fetchImpl ?? fetch
  const printer = deps.printer ?? printBytes
  const log = deps.log ?? ((...args) => console.log('[print-bridge]', ...args))
  const logError = deps.logError ?? ((...args) => console.error('[print-bridge]', ...args))

  if (!config.bridgeSecret) {
    throw new Error('PRINT_BRIDGE_SECRET is required (the app API fails closed without it)')
  }

  const parsedWindows = parseActiveHours(config.activeHours)
  if (config.activeHours != null && parsedWindows == null && !/^(all|off|always|24\/7)$/i.test(String(config.activeHours).trim())) {
    // A malformed schedule disables the optimisation, never printing.
    logError(`ACTIVE_HOURS "${config.activeHours}" is not valid (expected e.g. "11-15,17-22"); polling all day`)
  }
  config.activeHoursWindows = parsedWindows

  let pollingTimer = null
  let pollInFlight = false
  let stopped = false
  let lastPrintAt = null
  let printedCount = 0

  /**
   * Report the printer outcome for a claimed job. The claim token proves this
   * bridge still holds the lease; a stale token is a server-side no-op. A
   * missing token cannot be acked (the route requires it), so skip with an
   * explicit log instead of firing a guaranteed 400. An ack failure is logged,
   * not retried locally: the server lease expires after 60 seconds and the
   * job becomes claimable again.
   */
  async function ackJob(jobId, success, error = null, claimToken = null) {
    if (!claimToken) {
      logError(`ack skipped for ${safeJobId(jobId)}: missing claim token`)
      return
    }
    const body = success ? { success: true } : { success: false, error }
    body.claim_token = claimToken
    try {
      const res = await fetchImpl(`${config.appUrl}/api/print/jobs/${jobId}/ack`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authorization: `Bearer ${config.bridgeSecret}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ACK_TIMEOUT_MS),
      })
      if (!res.ok) {
        logError(`ack failed for ${safeJobId(jobId)}: HTTP ${res.status}`)
      }
    } catch {
      logError(`ack unreachable for ${safeJobId(jobId)}`)
    }
  }

  async function printTask(task) {
    const bytes = Buffer.from(task.bytes, 'base64')
    try {
      await printer(new Uint8Array(bytes), config)
    } catch (err) {
      // Error text is sent to the app for the job's last_error, but never
      // echoed into the bridge log — a hostile printer/network error could
      // otherwise forge log lines (CWE-117).
      const message = String(err?.message ?? 'printer error').slice(0, 500)
      // The server owns retry/backoff: ack the failure so the lease is
      // released with the printer's error recorded on the job.
      logError(`print failed for ${safeJobId(task.jobId)}; acked for retry`)
      await ackJob(task.jobId, false, message, task.claimToken)
      return
    }
    lastPrintAt = new Date().toISOString()
    printedCount += 1
    log(`printed ${safeJobId(task.jobId)} (${bytes.length} bytes)`)
    await ackJob(task.jobId, true, null, task.claimToken)
  }

  async function pollOnce() {
    let payload
    try {
      const res = await fetchImpl(
        `${config.appUrl}/api/print/jobs/claim`,
        {
          headers: { authorization: `Bearer ${config.bridgeSecret}` },
          signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS),
        }
      )
      if (!res.ok) {
        logError(`claim failed: HTTP ${res.status}`)
        return
      }
      payload = await res.json()
    } catch (err) {
      logError('claim unreachable (network/config error)')
      return
    }
    const tasks = decodeClaimResponse(payload)
    for (const task of tasks) {
      await printTask(task)
    }
  }

  const server = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }

    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors })
      res.end(
        JSON.stringify({
          ok: true,
          printer: `${config.printerHost}:${config.printerPort}`,
          autoPrint: config.autoPrint !== false && !deps.noAutoPrint,
          activeHours: config.activeHours,
          timeZone: config.timeZone,
          pollDelayMs: nextPollDelayMs(config, new Date()),
          lastPrintAt,
          printedCount,
        })
      )
      return
    }

    if (req.method === 'POST' && req.url === '/print') {
      if (config.bridgeToken) {
        const auth = req.headers.authorization ?? ''
        if (auth !== `Bearer ${config.bridgeToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json', ...cors })
          res.end(JSON.stringify({ error: 'Invalid bridge token' }))
          return
        }
      }
      let raw = ''
      req.on('data', (chunk) => {
        raw += chunk
      })
      req.on('end', async () => {
        let body
        try {
          body = JSON.parse(raw)
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json', ...cors })
          res.end(JSON.stringify({ error: 'Invalid JSON' }))
          return
        }
        const { order_id: orderId, type = 'receipt' } = body
        if (!orderId) {
          res.writeHead(400, { 'Content-Type': 'application/json', ...cors })
          res.end(JSON.stringify({ error: 'order_id is required' }))
          return
        }
        try {
          const appRes = await fetchImpl(`${config.appUrl}/api/print/jobs/render`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              authorization: `Bearer ${config.bridgeSecret}`,
            },
            body: JSON.stringify({ order_id: orderId, type, reprint: body.reprint ?? true }),
          })
          if (!appRes.ok) {
            const text = await appRes.text().catch(() => '')
            res.writeHead(502, { 'Content-Type': 'application/json', ...cors })
            res.end(JSON.stringify({ error: `render failed: HTTP ${appRes.status}`, detail: text.slice(0, 200) }))
            return
          }
          const rendered = await appRes.json()
          // Manual prints surface printer failures to the page immediately —
          // no silent retry queue (staff sees the error and can retry).
          const bytes = Buffer.from(rendered.bytes, 'base64')
          await printer(new Uint8Array(bytes), config)
          lastPrintAt = new Date().toISOString()
          printedCount += 1
          log(`printed ${safeJobId(`${orderId}:${type}`)} (${bytes.length} bytes)`)
          res.writeHead(200, { 'Content-Type': 'application/json', ...cors })
          res.end(JSON.stringify({ ok: true, type: rendered.type, order_number: rendered.order_number }))
        } catch (err) {
          res.writeHead(502, { 'Content-Type': 'application/json', ...cors })
          res.end(JSON.stringify({ error: err.message }))
        }
      })
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json', ...cors })
    res.end(JSON.stringify({ error: 'Not found' }))
  })

  server.listen(config.bridgePort, '127.0.0.1')

  function startPolling() {
    if (config.autoPrint === false || deps.noAutoPrint || config.pollMs <= 0) return
    // Self-scheduling instead of setInterval: the delay is re-evaluated every
    // tick so the bridge speeds up when trading hours start and slows down
    // when they end, without a restart. Scheduling after the poll resolves
    // keeps single-flight — a batch can outlast the poll interval (3 jobs ×
    // 8s), and a tick mid-print would claim another batch and print to the
    // same socket concurrently.
    const scheduleNext = () => {
      if (stopped) return
      const delay = nextPollDelayMs(config, new Date())
      pollingTimer = setTimeout(() => {
        if (stopped) return
        pollInFlight = true
        void pollOnce()
          .catch((err) => logError(`poll failed: ${err?.message ?? err}`))
          .finally(() => {
            pollInFlight = false
            scheduleNext()
          })
      }, delay)
    }
    scheduleNext()
  }

  return {
    server,
    config,
    pollOnce,
    startPolling,
    stopBridge: () => {
      stopped = true
      if (pollingTimer) clearTimeout(pollingTimer)
      return new Promise((resolve) => server.close(resolve))
    },
    stats: () => ({ printedCount, lastPrintAt }),
  }
}

// Auto-start when run directly: node scripts/print-bridge/print-bridge.mjs
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const bridge = startBridge({
    appUrl: process.env.APP_URL || DEFAULTS.appUrl,
    bridgeSecret: process.env.PRINT_BRIDGE_SECRET,
    bridgeToken: process.env.BRIDGE_TOKEN,
    printerHost: process.env.PRINTER_HOST || DEFAULTS.printerHost,
    printerPort: Number(process.env.PRINTER_PORT || DEFAULTS.printerPort),
    bridgePort: Number(process.env.BRIDGE_PORT || DEFAULTS.bridgePort),
    pollMs: Number(process.env.POLL_MS || DEFAULTS.pollMs),
    idlePollMs: Number(process.env.IDLE_POLL_MS || DEFAULTS.idlePollMs),
    activeHours: process.env.ACTIVE_HOURS ?? DEFAULTS.activeHours,
    timeZone: process.env.BRIDGE_TIMEZONE || DEFAULTS.timeZone,
  })
  bridge.startPolling()
  console.log(
    `[print-bridge] listening on 127.0.0.1:${bridge.config.bridgePort}, printer ${bridge.config.printerHost}:${bridge.config.printerPort}, polling ${bridge.config.appUrl} every ${bridge.config.pollMs}ms (${bridge.config.idlePollMs}ms outside ${bridge.config.activeHours} ${bridge.config.timeZone})`
  )
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      void bridge.stopBridge().then(() => process.exit(0))
    })
  }
}
