import { describe, it, expect, afterEach } from 'vitest'
import { startBridge, decodeClaimResponse, printBytes, safeJobId } from './print-bridge.mjs'

const CONFIG = {
  appUrl: 'https://app.test',
  bridgeSecret: 'bridge-secret',
  bridgeToken: 'page-token',
  printerHost: '127.0.0.1',
  printerPort: 9100,
  bridgePort: 0, // ephemeral
  pollMs: 0,
  autoPrint: false,
}

const APP = 'https://app.test'
const JOB_ID = '9f1c1b1e-3a2b-4c5d-8e7f-0a1b2c3d4e5f'
const JOB = {
  job_id: JOB_ID,
  order_id: 'order-1',
  type: 'kitchen_docket',
  bytes: Buffer.from([0x1b, 0x40]).toString('base64'),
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
    expect(tasks[0]).toMatchObject({ jobId: JOB_ID, type: 'kitchen_docket' })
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
    expect(JSON.parse(ack.init.body)).toEqual({ success: true })
  })

  it('acks a printer failure and does not retry the job locally', async () => {
    let attempts = 0
    const acks = []
    const deps = {
      log: () => {},
      logError: () => {},
      printer: async () => {
        attempts += 1
        throw new Error('printer offline')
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
    expect(acks).toEqual([{ success: false, error: 'printer offline' }])
    expect(bridge.stats().retrying).toBe(0)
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

  it('refuses to start without PRINT_BRIDGE_SECRET', () => {
    expect(() => startBridge({ ...CONFIG, bridgeSecret: undefined }, fakeDeps().deps)).toThrow(
      /PRINT_BRIDGE_SECRET is required/
    )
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
