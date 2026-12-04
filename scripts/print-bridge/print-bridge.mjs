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
 * BRIDGE_PORT, POLL_MS, BRIDGE_TOKEN (optional: require it on /print).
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Legacy (flag-off) claims write the printed marker before the printer runs,
 * so a transient failure would lose the job. Retry those locally a bounded
 * number of times; durable queue jobs are retried by the server instead.
 */
const MAX_LOCAL_RETRIES = 3
const MAX_RETRY_QUEUE = 100

/** Bound the polling fetch so one blackholed connection cannot stall printing. */
const CLAIM_TIMEOUT_MS = 10_000
const ACK_TIMEOUT_MS = 5_000

/**
 * Only durable print_jobs ids can be acknowledged. The legacy claim path
 * returns `<order_id>:<type>` composites, which have no queue row.
 */
function isQueueJobId(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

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

  let pollingTimer = null
  let pollInFlight = false
  let stopped = false
  let lastPrintAt = null
  let printedCount = 0
  /** Legacy jobs awaiting a local retry; drained once per poll. */
  const retryQueue = []

  /**
   * Report the printer outcome for a claimed job. The claim token proves this
   * bridge still holds the lease; a stale token is a server-side no-op. A
   * missing token cannot be acked (the route requires it), so skip with an
   * explicit log instead of firing a guaranteed 400. An ack failure is logged,
   * not retried locally: the server lease expires after 60 seconds and the
   * job becomes claimable again.
   */
  async function ackJob(jobId, success, error = null, claimToken = null) {
    if (!isQueueJobId(jobId)) return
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
      if (isQueueJobId(task.jobId)) {
        // Durable queue: the server owns retry/backoff.
        logError(`print failed for ${safeJobId(task.jobId)}; acked for retry`)
        await ackJob(task.jobId, false, message, task.claimToken)
        return
      }
      // Legacy claim: the printed marker is already written, so a local retry
      // buffer is the only thing between this failure and a lost docket.
      if (retryQueue.length >= MAX_RETRY_QUEUE) {
        logError(`print failed for ${safeJobId(task.jobId)}; retry queue full, dropped`)
        return
      }
      retryQueue.push({ task, attempts: 0 })
      logError(`print failed for ${safeJobId(task.jobId)}; queued for local retry`)
      return
    }
    lastPrintAt = new Date().toISOString()
    printedCount += 1
    log(`printed ${safeJobId(task.jobId)} (${bytes.length} bytes)`)
    await ackJob(task.jobId, true, null, task.claimToken)
  }

  /**
   * Retry legacy jobs that failed to print. Runs once per poll so a printer
   * that comes back online recovers without a second claim (there is none in
   * the legacy path). Gives up after MAX_LOCAL_RETRIES and surfaces the loss
   * in the log.
   */
  async function drainRetries() {
    if (retryQueue.length === 0) return
    const pending = retryQueue.splice(0)
    for (const entry of pending) {
      const bytes = Buffer.from(entry.task.bytes, 'base64')
      try {
        await printer(new Uint8Array(bytes), config)
        lastPrintAt = new Date().toISOString()
        printedCount += 1
        log(`printed ${safeJobId(entry.task.jobId)} (${bytes.length} bytes, local retry)`)
      } catch {
        entry.attempts += 1
        if (entry.attempts >= MAX_LOCAL_RETRIES) {
          logError(
            `giving up on ${safeJobId(entry.task.jobId)} after ${MAX_LOCAL_RETRIES} local retries`
          )
        } else {
          retryQueue.push(entry)
        }
      }
    }
  }

  async function pollOnce() {
    // Retry legacy failures from the previous poll first, so a freshly queued
    // job waits at least one poll interval before its next attempt.
    await drainRetries()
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
          lastPrintAt,
          printedCount,
          retrying: retryQueue.length,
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
    // Single-flight: a batch can outlast the poll interval (3 jobs × 8s), and
    // a second tick while it is printing would claim another batch and print
    // to the same socket concurrently.
    pollingTimer = setInterval(() => {
      if (stopped || pollInFlight) return
      pollInFlight = true
      void pollOnce()
        .catch((err) => logError(`poll failed: ${err?.message ?? err}`))
        .finally(() => {
          pollInFlight = false
        })
    }, config.pollMs)
  }

  return {
    server,
    config,
    pollOnce,
    startPolling,
    stopBridge: () => {
      stopped = true
      if (pollingTimer) clearInterval(pollingTimer)
      return new Promise((resolve) => server.close(resolve))
    },
    stats: () => ({ printedCount, lastPrintAt, retrying: retryQueue.length }),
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
  })
  bridge.startPolling()
  console.log(
    `[print-bridge] listening on 127.0.0.1:${bridge.config.bridgePort}, printer ${bridge.config.printerHost}:${bridge.config.printerPort}, polling ${bridge.config.appUrl} every ${bridge.config.pollMs}ms`
  )
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      void bridge.stopBridge().then(() => process.exit(0))
    })
  }
}
