import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  startBridge,
  decodeClaimResponse,
  printBytes,
  safeJobId,
  parseActiveHours,
  isWithinActiveHours,
  nextPollDelayMs,
} from './print-bridge.mjs'

const CONFIG = {
  appUrl: 'https://app.test',
  bridgeSecret: 'bridge-secret',
  bridgeToken: 'page-token',
  printerHost: '127.0.0.1',
  printerPort: 9100,
  bridgePort: 0, // ephemeral
  pollMs: 0,
  autoPrint: false,
  // Polling tests must not depend on the wall clock: the schedule would slow
  // the interval outside MYT trading hours and make them flaky.
  activeHours: 'all',
}

const APP = 'https://app.test'
const JOB_ID = '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'
const CLAIM_TOKEN = '7b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e'
const JOB = {
  job_id: JOB_ID,
  order_id: 'order-1',
  type: 'kitchen_docket',
  bytes: Buffer.from([0x1b, 0x40]).toString('base64'),
  claim_token: CLAIM_TOKEN,
}

function fakeDeps() {
  const printed = []
  const appFetches = []
  return {
    printed,
    appFetches,
    deps: {
      log: () => {},
      logError: () => {},
      printer: async (bytes) => {
        printed.push(Array.from(bytes))
      },
      fetchImpl: async (url, init) => {
        appFetches.push({ url, init })
        if (url.endsWith('/api/print/jobs/claim')) {
          return new Response(JSON.stringify({ ok: true, jobs: [JOB] }), { status: 200 })
        }
        if (url.endsWith('/api/print/jobs/render')) {
          return new Response(
            JSON.stringify({ ok: true, order_number: 'MK1', type: 'receipt', bytes: JOB.bytes }),
            { status: 200 }
          )
        }
        if (url.endsWith(`/api/print/jobs/${JOB_ID}/ack`)) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      },
    },
  }
}

async function listen(bridge) {
  await new Promise((resolve) => bridge.server.once('listening', resolve))
  const { port } = bridge.server.address()
  return port
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
const cleanups = []

describe('decodeClaimResponse', () => {
  it('maps claim payloads to print tasks and drops malformed jobs', () => {
    const tasks = decodeClaimResponse({
      ok: true,
      jobs: [JOB, { job_id: 'bad', bytes: '' }, null],
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      jobId: JOB_ID,
      type: 'kitchen_docket',
      claimToken: CLAIM_TOKEN,
    })
    expect(decodeClaimResponse(null)).toEqual([])
  })
})

describe('printBytes', () => {
  it('sends bytes over TCP and resolves on drain', async () => {
    const connections = []
    const socketFactory = (opts, cb) => {
      connections.push(opts)
      const handlers = {}
      const socket = {
        end: (_data, done) => {
          handlers.end?.()
          done()
        },
        setTimeout: () => {},
        on: (event, fn) => {
          handlers[event] = fn
        },
        destroy: () => handlers.error?.(new Error('destroyed')),
      }
      queueMicrotask(cb)
      return socket
    }
    await printBytes(new Uint8Array([1, 2]), CONFIG, socketFactory)
    expect(connections[0]).toMatchObject({ host: '127.0.0.1', port: 9100 })
  })
})

describe('bridge HTTP surface', () => {
  it('health reports printer target and stats', async () => {
    const { deps } = fakeDeps()
    const bridge = startBridge(CONFIG, deps)
    cleanups.push(bridge.stopBridge)
    const port = await listen(bridge)

    const res = await fetch(`http://127.0.0.1:${port}/health`)
    const json = await res.json()
    expect(json).toMatchObject({
      ok: true,
      printer: '127.0.0.1:9100',
      autoPrint: false,
      printedCount: 0,
    })
  })

  it('/print renders via the app and prints the bytes (bridge token auth)', async () => {
    const { deps, printed, appFetches } = fakeDeps()
    const bridge = startBridge(CONFIG, deps)
    cleanups.push(bridge.stopBridge)
    const port = await listen(bridge)

    const denied = await fetch(`http://127.0.0.1:${port}/print`, {
      method: 'POST',
      body: JSON.stringify({ order_id: 'order-1', type: 'receipt' }),
    })
    expect(denied.status).toBe(401)

    const res = await fetch(`http://127.0.0.1:${port}/print`, {
      method: 'POST',
      headers: { authorization: 'Bearer page-token' },
      body: JSON.stringify({ order_id: 'order-1', type: 'receipt' }),
    })
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json).toMatchObject({ ok: true, type: 'receipt', order_number: 'MK1' })
    expect(appFetches[0].url).toBe(`${APP}/api/print/jobs/render`)
    expect(appFetches[0].init.body).toContain('"order_id":"order-1"')
    expect(printed).toHaveLength(1)
    expect(bridge.stats().printedCount).toBe(1)
  })

  it('auto-print polls the claim endpoint, prints, then acks the job', async () => {
    const { deps, printed, appFetches } = fakeDeps()
    const bridge = startBridge({ ...CONFIG, pollMs: 0 }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()

    expect(appFetches[0].url).toBe(`${APP}/api/print/jobs/claim`)
    expect(appFetches[0].init.headers.authorization).toBe('Bearer bridge-secret')
    expect(printed).toHaveLength(1)

    const ack = appFetches.find((fetch) => fetch.url === `${APP}/api/print/jobs/${JOB_ID}/ack`)
    expect(ack).toBeTruthy()
    expect(ack.init.method).toBe('POST')
    expect(ack.init.headers.authorization).toBe('Bearer bridge-secret')
    expect(JSON.parse(ack.init.body)).toEqual({ success: true, claim_token: CLAIM_TOKEN })
  })

  it('acks a printer failure and does not retry the job locally', async () => {
    let attempts = 0
    const acks = []
    const deps = {
      log: () => {},
      logError: () => {},
      printer: async () => {
        attempts += 1
        throw Object.assign(new Error('printer offline'), { mayHavePrinted: false })
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith('/api/print/jobs/claim')) {
          return new Response(JSON.stringify({ ok: true, jobs: [JOB] }), { status: 200 })
        }
        if (url.endsWith(`/api/print/jobs/${JOB_ID}/ack`)) {
          acks.push(JSON.parse(init.body))
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      },
    }
    const bridge = startBridge({ ...CONFIG }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()

    expect(attempts).toBe(1)
    expect(acks).toEqual([
      { success: false, error: 'printer offline', claim_token: CLAIM_TOKEN },
    ])
  })

  it('logs an ack failure after a successful print without failing the batch', async () => {
    const errors = []
    const deps = {
      log: () => {},
      logError: (...args) => errors.push(args.join(' ')),
      printer: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith('/api/print/jobs/claim')) {
          return new Response(JSON.stringify({ ok: true, jobs: [JOB] }), { status: 200 })
        }
        return new Response('ack unavailable', { status: 503 })
      },
    }
    const bridge = startBridge({ ...CONFIG }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()

    expect(bridge.stats().printedCount).toBe(1)
    expect(errors.join('\n')).toContain('ack failed')
  })

  it('skips the print with an explicit log when a queue job has no claim token', async () => {
    const errors = []
    const ackBodies = []
    const deps = {
      log: () => {},
      logError: (...args) => errors.push(args.join(' ')),
      printer: async () => {},
      fetchImpl: async (url, init) => {
        if (url.endsWith('/api/print/jobs/claim')) {
          return new Response(
            JSON.stringify({ ok: true, jobs: [{ ...JOB, claim_token: null }] }),
            { status: 200 }
          )
        }
        if (url.includes('/ack')) ackBodies.push(init.body)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    }
    const bridge = startBridge({ ...CONFIG }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()

    expect(bridge.stats().printedCount).toBe(0)
    // A response without a claim token cannot prove ownership.
    expect(ackBodies).toEqual([])
    expect(errors.join('\n')).toContain('missing claim token')
  })

  it('refuses to start without PRINT_BRIDGE_SECRET', () => {
    expect(() => startBridge({ ...CONFIG, bridgeSecret: undefined }, fakeDeps().deps)).toThrow(
      /PRINT_BRIDGE_SECRET is required/
    )
  })
})

describe('failed prints', () => {
  it('acks a failed print for server-side retry instead of retrying locally', async () => {
    const errors = []
    const acks = []
    let printAttempts = 0
    const deps = {
      log: () => {},
      logError: (...args) => errors.push(args.join(' ')),
      printer: async () => {
        printAttempts += 1
        throw Object.assign(new Error('printer offline'), { mayHavePrinted: false })
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith('/api/print/jobs/claim')) {
          return new Response(
            JSON.stringify({ ok: true, jobs: printAttempts === 0 ? [JOB] : [] }),
            { status: 200 }
          )
        }
        if (init?.method === 'POST' && url.includes('/ack')) acks.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    }
    const bridge = startBridge({ ...CONFIG }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()
    await bridge.pollOnce()

    // The server owns retry/backoff: exactly one attempt, then an ack that
    // records the printer error and releases the lease.
    expect(printAttempts).toBe(1)
    expect(acks).toEqual([{ success: false, error: 'printer offline', claim_token: CLAIM_TOKEN }])
    expect(bridge.stats().printedCount).toBe(0)
    expect(errors.join('\n')).toContain('acked for retry')
  })
})

describe('active-hours polling schedule', () => {
  const TZ = 'Asia/Kuala_Lumpur'
  // MYT is UTC+8, so 03:30Z is 11:30 local.
  const myt = (isoUtc) => new Date(isoUtc)

  it('parses trading windows and rejects malformed specs', () => {
    expect(parseActiveHours('11-15,17-22')).toEqual([
      [11, 15],
      [17, 22],
    ])
    expect(parseActiveHours(' 11-15 , 17-22 ')).toEqual([
      [11, 15],
      [17, 22],
    ])
    // Disabled schedules.
    expect(parseActiveHours('')).toBeNull()
    expect(parseActiveHours('off')).toBeNull()
    expect(parseActiveHours('all')).toBeNull()
    // A typo must never stop printing: invalid input means "poll all day".
    expect(parseActiveHours('11am-3pm')).toBeNull()
    expect(parseActiveHours('15-11')).toBeNull()
    expect(parseActiveHours('11-25')).toBeNull()
    expect(parseActiveHours('11-15,')).toBeNull()
  })

  it('is active only inside the windows, in the bridge timezone', () => {
    const windows = parseActiveHours('11-15,17-22')
    expect(isWithinActiveHours(myt('2026-12-07T03:00:00Z'), windows, TZ)).toBe(true) // 11:00
    expect(isWithinActiveHours(myt('2026-12-07T06:59:00Z'), windows, TZ)).toBe(true) // 14:59
    expect(isWithinActiveHours(myt('2026-12-07T07:00:00Z'), windows, TZ)).toBe(false) // 15:00
    expect(isWithinActiveHours(myt('2026-12-07T08:59:00Z'), windows, TZ)).toBe(false) // 16:59
    expect(isWithinActiveHours(myt('2026-12-07T09:00:00Z'), windows, TZ)).toBe(true) // 17:00
    expect(isWithinActiveHours(myt('2026-12-07T13:59:00Z'), windows, TZ)).toBe(true) // 21:59
    expect(isWithinActiveHours(myt('2026-12-07T14:00:00Z'), windows, TZ)).toBe(false) // 22:00
    expect(isWithinActiveHours(myt('2026-12-07T18:00:00Z'), windows, TZ)).toBe(false) // 02:00
  })

  it('polls all day when the schedule is disabled or unparseable', () => {
    const at = myt('2026-12-07T18:00:00Z') // 02:00 MYT, outside any window
    expect(isWithinActiveHours(at, null, TZ)).toBe(true)
    expect(isWithinActiveHours(at, null, 'Not/AZone')).toBe(true)
  })

  it('uses the fast interval inside hours and the idle interval outside', () => {
    const config = {
      pollMs: 4000,
      idlePollMs: 60000,
      timeZone: TZ,
      activeHoursWindows: parseActiveHours('11-15,17-22'),
    }
    expect(nextPollDelayMs(config, myt('2026-12-07T04:00:00Z'))).toBe(4000) // 12:00
    expect(nextPollDelayMs(config, myt('2026-12-07T18:00:00Z'))).toBe(60000) // 02:00
    // idlePollMs never slows polling below pollMs (a misconfiguration is not a stop).
    expect(nextPollDelayMs({ ...config, idlePollMs: 0 }, myt('2026-12-07T18:00:00Z'))).toBe(4000)
  })

  it('keeps printing on schedule even with a malformed schedule string', async () => {
    const { deps } = fakeDeps()
    const bridge = startBridge(
      { ...CONFIG, autoPrint: true, pollMs: 1000, activeHours: 'nonsense' },
      deps
    )
    cleanups.push(bridge.stopBridge)
    expect(bridge.config.activeHoursWindows).toBeNull()
  })
})

describe('poll single-flight', () => {
  it('does not claim again while a batch is still printing', async () => {
    vi.useFakeTimers()
    try {
      let claims = 0
      let releasePrint
      const deps = {
        log: () => {},
        logError: () => {},
        printer: () =>
          new Promise((resolve) => {
            releasePrint = resolve
          }),
        fetchImpl: async (url) => {
          if (url.endsWith('/api/print/jobs/claim')) {
            claims += 1
            return new Response(JSON.stringify({ ok: true, jobs: [JOB] }), { status: 200 })
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        },
      }
      const bridge = startBridge({ ...CONFIG, autoPrint: true, pollMs: 1000 }, deps)
      cleanups.push(bridge.stopBridge)
      bridge.startPolling()

      await vi.advanceTimersByTimeAsync(1000) // first poll starts; print hangs
      await vi.advanceTimersByTimeAsync(3000) // three more ticks must be ignored
      expect(claims).toBe(1)

      releasePrint()
      await vi.advanceTimersByTimeAsync(0)
      expect(claims).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('log injection hardening', () => {
  it('reduces job ids to a validated shape before logging', () => {
    expect(safeJobId('9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f:kitchen_docket')).toBe(
      '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f:kitchen_docket'
    )
    // Unknown types and anything off-shape collapse to a constant — so a crafted
    // id can never reach the log (CWE-117).
    expect(safeJobId('9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f:bogus')).toBe(
      '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'
    )
    expect(safeJobId('order-1\n[print-bridge] FORGED')).toBe('(unrecognised job)')
    expect(safeJobId(undefined)).toBe('(unrecognised job)')
  })

  it('never logs externally-supplied ids or error text verbatim', async () => {
    const logged = []
    const errors = []
    const hostile = {
      ...JOB,
      job_id: 'order-1\n[print-bridge] FORGED ERROR LINE',
    }
    const bridge = startBridge(
      { ...CONFIG, autoPrint: false },
      {
        log: (...a) => logged.push(a.join(' ')),
        logError: (...a) => errors.push(a.join(' ')),
        printer: async () => {
          throw new Error('boom\n[print-bridge] FORGED FROM PRINTER ERROR')
        },
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, jobs: [hostile] }), { status: 200 }),
      }
    )
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()

    const output = [...logged, ...errors].join('\n')
    expect(output).not.toContain('FORGED')
    expect(output).toContain('(unrecognised job)')
    // One log line per call — no forged extras from embedded newlines.
    for (const line of [...logged, ...errors]) expect(line).not.toContain('\n')
  })
})

describe('durable job recovery', () => {
  it('prints a reclaimed durable job once after a printer failure', async () => {
    const printed = []
    const acks = []
    const SECOND_TOKEN = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f'
    let claims = 0
    const deps = {
      log: () => {},
      logError: () => {},
      printer: async (bytes) => {
        printed.push(Array.from(bytes))
        if (printed.length === 1) throw Object.assign(new Error('printer offline'), { mayHavePrinted: false })
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith('/api/print/jobs/claim')) {
          claims += 1
          const job = claims === 2 ? { ...JOB, claim_token: SECOND_TOKEN } : JOB
          return new Response(
            JSON.stringify({ ok: true, jobs: claims <= 2 ? [job] : [] }),
            { status: 200 }
          )
        }
        if (url.endsWith(`/api/print/jobs/${JOB_ID}/ack`)) {
          acks.push(JSON.parse(init.body))
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        return new Response('not found', { status: 404 })
      },
    }
    const bridge = startBridge({ ...CONFIG }, deps)
    cleanups.push(bridge.stopBridge)

    await bridge.pollOnce()
    expect(printed).toHaveLength(1)
    expect(acks).toEqual([
      { success: false, error: 'printer offline', claim_token: CLAIM_TOKEN },
    ])

    // The server backs the job off and hands it back under a fresh lease.
    await bridge.pollOnce()
    expect(printed).toHaveLength(2)
    expect(bridge.stats().printedCount).toBe(1)
    expect(acks).toEqual([
      { success: false, error: 'printer offline', claim_token: CLAIM_TOKEN },
      { success: true, claim_token: SECOND_TOKEN },
    ])
  })
})
