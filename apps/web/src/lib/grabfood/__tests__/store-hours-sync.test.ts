import { beforeEach, describe, expect, it, vi } from 'vitest'

const grabState = vi.hoisted(() => ({
  disabled: null as null | { ok: false; status: number; error: string },
  merchantId: 'merchant-1' as string | null,
  runtime: true,
  mock: false,
}))

vi.mock('@/lib/grabfood/guard', () => ({
  requireGrabFoodEnabled: () => grabState.disabled,
  outboundMerchantId: () => grabState.merchantId,
  grabFoodRuntimeEnabled: () => grabState.runtime,
  isMock: () => grabState.mock,
}))

const getStoreHoursMock = vi.fn()
const updateOpeningHoursMock = vi.fn()
const FakeApiError = vi.hoisted(() => {
  return class FakeApiError extends Error {
    readonly status: number
    readonly path: string
    constructor(message: string, status: number, path: string) {
      super(message)
      this.status = status
      this.path = path
    }
  }
})
vi.mock('../client', () => ({
  createGrabFoodClient: () => ({
    getStoreHours: (...args: unknown[]) => getStoreHoursMock(...args),
    updateOpeningHours: (...args: unknown[]) => updateOpeningHoursMock(...args),
  }),
  GrabFoodApiError: FakeApiError,
}))

import {
  ensureFreshStoreHours,
  pullStoreHours,
  pushPendingHours,
  readSyncStatus,
} from '../store-hours-sync'

const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '23:00' },
  sat: { open: '11:00', close: '23:00' },
  sun: null,
}

const GRAB_PAYLOAD = {
  openingHour: {
    mon: [{ startTime: '11:00', endTime: '22:00' }],
    tue: [{ startTime: '11:00', endTime: '22:00' }],
    wed: [{ startTime: '11:00', endTime: '22:00' }],
    thu: [{ startTime: '11:00', endTime: '22:00' }],
    fri: [{ startTime: '11:00', endTime: '23:00' }],
    sat: [{ startTime: '11:00', endTime: '23:00' }],
    sun: [],
  },
}

interface FakeOptions {
  mirrorHours?: unknown
  stagedHours?: unknown
  /** Overrides the recorded time of the last successful pull. */
  pulledAt?: string | null
  /** Schedule Grab showed at our previous sync — the baseline for conflicts. */
  baselineHours?: unknown
  baselineAt?: string | null
  rpcClaim?: unknown[] | null
  rpcClaimError?: unknown
  rpcFinishFails?: boolean
}

function makeSupabase(options: FakeOptions = {}) {
  const writes: { table: string; payload: Record<string, unknown> }[] = []
  const rpcs: { name: string; args: Record<string, unknown> }[] = []
  const reads: string[] = []

  const supabase = {
    from(table: string) {
      return {
        select(columns: string) {
          reads.push(`${table}.${columns}`)
          const query = {
            order: () => query,
            limit: () => query,
            eq: () => query,
            maybeSingle: async () => ({
              data:
                table === 'store_settings'
                  ? { id: 'store-1', operating_hours: options.mirrorHours ?? HOURS }
                  : {
                      desired_hours: options.stagedHours ?? null,
                      last_pulled_hours: options.baselineHours ?? null,
                      last_pulled_at:
                        options.pulledAt !== undefined
                          ? options.pulledAt
                          : options.baselineHours
                            ? (options.baselineAt ?? '2026-12-09T03:00:00.000Z')
                            : null,
                      last_pushed_hours: null,
                      last_pushed_at: null,
                    },
              error: null,
            }),
            single: async () => ({
              data: table === 'store_settings' ? { id: 'store-1' } : null,
              error: null,
            }),
          }
          return query
        },
        update(payload: Record<string, unknown>) {
          writes.push({ table, payload })
          const query = {
            eq: () => Promise.resolve({ error: null }),
            select: () => query,
            maybeSingle: async () => ({ data: { id: 'store-1' }, error: null }),
          }
          return query
        },
        upsert(payload: Record<string, unknown>) {
          writes.push({ table, payload })
          return Promise.resolve({ error: null })
        },
      }
    },
    rpc(name: string, args: Record<string, unknown>) {
      rpcs.push({ name, args })
      if (name === 'claim_grabfood_store_hours_push') {
        return Promise.resolve({
          data: options.rpcClaim ?? null,
          error: options.rpcClaimError ?? null,
        })
      }
      return Promise.resolve({ data: !options.rpcFinishFails, error: null })
    },
  }

  return { supabase, writes, rpcs, reads }
}

beforeEach(() => {
  getStoreHoursMock.mockReset()
  updateOpeningHoursMock.mockReset()
  grabState.disabled = null
  grabState.merchantId = 'merchant-1'
  grabState.runtime = true
  grabState.mock = false
  getStoreHoursMock.mockResolvedValue(GRAB_PAYLOAD)
  updateOpeningHoursMock.mockResolvedValue({})
})

describe('pullStoreHours', () => {
  it('mirrors Grab hours and records the pull', async () => {
    const { supabase, writes } = makeSupabase({ mirrorHours: { mon: null } })

    const result = await pullStoreHours(supabase as never)

    expect(result.changed).toBe(true)
    expect(result.hours).toEqual(HOURS)
    expect(result.warnings).toEqual([])
    expect(result.discardedPending).toBe(false)
    expect(getStoreHoursMock).toHaveBeenCalledWith('merchant-1')
    expect(writes).toEqual([
      { table: 'store_settings', payload: { operating_hours: HOURS } },
      {
        table: 'grabfood_store_hours_sync',
        payload: expect.objectContaining({ last_pulled_hours: HOURS }),
      },
    ])
  })

  it('leaves the mirror alone when Grab already matches', async () => {
    const { supabase, writes } = makeSupabase({ mirrorHours: HOURS })

    const result = await pullStoreHours(supabase as never)

    expect(result.changed).toBe(false)
    expect(writes.filter((w) => w.table === 'store_settings')).toEqual([])
  })

  it('keeps a staged edit Grab has not received yet', async () => {
    // The cron pulls before it pushes, so clearing here would delete every
    // staff change before it ever reached Grab.
    const { supabase, writes } = makeSupabase({
      mirrorHours: HOURS,
      stagedHours: { ...HOURS, mon: { open: '09:00', close: '18:00' } },
    })

    const result = await pullStoreHours(supabase as never)

    expect(result.pendingApplied).toBe(false)
    expect(result.discardedPending).toBe(false)
    // Only last_pulled_* is recorded; the queued edit is left untouched.
    expect(writes).not.toContainEqual(
      expect.objectContaining({ payload: expect.objectContaining({ desired_hours: null }) })
    )
  })

  it('drops a staged edit when Grab moved the schedule since our last sync', async () => {
    const { supabase, writes } = makeSupabase({
      mirrorHours: HOURS,
      stagedHours: { ...HOURS, mon: { open: '09:00', close: '18:00' } },
      baselineHours: { ...HOURS, mon: { open: '10:00', close: '20:00' } },
    })

    const result = await pullStoreHours(supabase as never)

    expect(result.discardedPending).toBe(true)
    expect(writes).toContainEqual({
      table: 'grabfood_store_hours_sync',
      payload: expect.objectContaining({
        desired_hours: null,
        last_error: expect.stringContaining('Grab changed these hours'),
      }),
    })
  })

  it('clears the stage queitly when Grab already applied it', async () => {
    const { supabase, writes } = makeSupabase({
      mirrorHours: HOURS,
      stagedHours: HOURS,
    })

    const result = await pullStoreHours(supabase as never)

    expect(result.pendingApplied).toBe(true)
    expect(result.discardedPending).toBe(false)
    expect(writes).toContainEqual({
      table: 'grabfood_store_hours_sync',
      payload: expect.objectContaining({ desired_hours: null, last_error: null }),
    })
  })

  it('never blanks the store on an unreadable Grab reply', async () => {
    const { supabase, writes } = makeSupabase({ mirrorHours: HOURS })
    getStoreHoursMock.mockResolvedValue({ openingHour: null })

    await expect(pullStoreHours(supabase as never)).rejects.toThrow(
      'unreadable store schedule'
    )
    expect(writes.filter((w) => w.table === 'store_settings')).toEqual([])
  })

  it('refuses to run without a verified merchant id', async () => {
    grabState.merchantId = null
    const { supabase } = makeSupabase()

    await expect(pullStoreHours(supabase as never)).rejects.toThrow(
      'GRABFOOD_MERCHANT_ID is not configured'
    )
    expect(getStoreHoursMock).not.toHaveBeenCalled()
  })

  it('refuses to run while the integration is disabled', async () => {
    grabState.disabled = { ok: false, status: 409, error: 'disabled' }
    const { supabase } = makeSupabase()

    await expect(pullStoreHours(supabase as never)).rejects.toThrow('disabled')
    expect(getStoreHoursMock).not.toHaveBeenCalled()
  })
})

describe('pushPendingHours', () => {
  it('sends the staged hours, then mirrors them', async () => {
    const { supabase, writes, rpcs } = makeSupabase({
      rpcClaim: [{ desired_hours: HOURS, attempts: 0, desired_at: '2026-12-09T04:00:00.000Z' }],
    })

    const result = await pushPendingHours(supabase as never)

    expect(result).toEqual({ pushed: true, errorReasons: [], hours: HOURS })
    expect(updateOpeningHoursMock).toHaveBeenCalledWith(
      'merchant-1',
      {
        mon: [{ startTime: '11:00', endTime: '22:00' }],
        tue: [{ startTime: '11:00', endTime: '22:00' }],
        wed: [{ startTime: '11:00', endTime: '22:00' }],
        thu: [{ startTime: '11:00', endTime: '22:00' }],
        fri: [{ startTime: '11:00', endTime: '23:00' }],
        sat: [{ startTime: '11:00', endTime: '23:00' }],
        sun: [],
      },
      true
    )
    expect(writes).toContainEqual({
      table: 'store_settings',
      payload: { operating_hours: HOURS },
    })
    expect(rpcs).toContainEqual({
      name: 'finish_grabfood_store_hours_push',
      args: expect.objectContaining({ p_success: true, p_pushed: HOURS, p_error: null }),
    })
  })

  it('passes Grab’s error reasons through without failing', async () => {
    const { supabase } = makeSupabase({
      rpcClaim: [{ desired_hours: HOURS, attempts: 0, desired_at: '2026-12-09T04:00:00.000Z' }],
    })
    updateOpeningHoursMock.mockResolvedValue({
      errorReasons: ['ClosingHoursIneffective'],
    })

    const result = await pushPendingHours(supabase as never)

    expect(result.pushed).toBe(true)
    expect(result.errorReasons).toEqual(['ClosingHoursIneffective'])
  })

  it('is a no-op when nothing is staged', async () => {
    const { supabase, writes } = makeSupabase({ rpcClaim: [] })

    const result = await pushPendingHours(supabase as never)

    expect(result).toEqual({
      pushed: false,
      errorReasons: [],
      skippedReason: 'rate limited',
    })
    expect(updateOpeningHoursMock).not.toHaveBeenCalled()
    expect(writes.filter((w) => w.table === 'store_settings')).toEqual([])
  })

  it('keeps the edit pending and the mirror on Grab hours when Grab rejects it', async () => {
    const { supabase, writes, rpcs } = makeSupabase({
      rpcClaim: [{ desired_hours: HOURS, attempts: 0, desired_at: '2026-12-09T04:00:00.000Z' }],
    })
    updateOpeningHoursMock.mockRejectedValue(
      new FakeApiError('ongoing order', 409, '/opening-hours')
    )

    await expect(pushPendingHours(supabase as never)).rejects.toThrow(
      'Grab rejected the hours (409): ongoing order'
    )
    expect(writes.filter((w) => w.table === 'store_settings')).toEqual([])
    expect(rpcs).toContainEqual({
      name: 'finish_grabfood_store_hours_push',
      args: expect.objectContaining({ p_success: false, p_pushed: null }),
    })
    // No clear of desired_hours: the edit is retried next window.
    expect(
      writes.find((w) => w.table === 'grabfood_store_hours_sync')
    ).toBeUndefined()
  })

  it('does nothing while the integration is disabled', async () => {
    grabState.disabled = { ok: false, status: 409, error: 'disabled' }
    const { supabase, rpcs } = makeSupabase()

    const result = await pushPendingHours(supabase as never)

    expect(result.skippedReason).toBe('disabled')
    expect(rpcs).toEqual([])
  })
})

describe('readSyncStatus', () => {
  function syncRow(pushCount: number, windowAt: string | null) {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                desired_hours: null,
                desired_at: null,
                last_pulled_hours: HOURS,
                last_pulled_at: '2026-12-09T04:00:00.000Z',
                last_pushed_hours: null,
                last_pushed_at: null,
                last_error: null,
                attempts: 0,
                push_count: pushCount,
                push_window_at: windowAt,
              },
              error: null,
            }),
          }),
        }),
      }),
    }
  }

  it('counts the pushes used in the current window', () => {
    const windowAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()

    return readSyncStatus(syncRow(2, windowAt) as never).then((status) => {
      expect(status?.pushesUsed).toBe(2)
      expect(status?.pushLimit).toBe(5)
      expect(status?.windowResetsAt).toBeNull()
    })
  })

  it('reports when a spent window frees up', () => {
    const windowAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()

    return readSyncStatus(syncRow(5, windowAt) as never).then((status) => {
      expect(status?.windowResetsAt).toBe(
        new Date(new Date(windowAt).getTime() + 24 * 60 * 60 * 1000).toISOString()
      )
    })
  })

  it('rolls the window over after a day', () => {
    const windowAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()

    return readSyncStatus(syncRow(5, windowAt) as never).then((status) => {
      expect(status?.pushesUsed).toBe(0)
      expect(status?.windowResetsAt).toBeNull()
    })
  })
})

describe('ensureFreshStoreHours', () => {
  // Distinct minutes keep the module-level retry throttle out of other tests.
  const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00.000Z`)

  it('does nothing while the integration is disabled', async () => {
    grabState.runtime = false
    const { supabase } = makeSupabase()

    const result = await ensureFreshStoreHours(supabase as never, {
      now: at('10:00'),
    })

    expect(result).toEqual({
      pulled: false,
      changed: false,
      skippedReason: 'disabled',
    })
    expect(getStoreHoursMock).not.toHaveBeenCalled()
  })

  it('leaves a mirror inside the freshness window alone', async () => {
    const { supabase } = makeSupabase({
      pulledAt: '2026-12-09T10:09:00.000Z',
    })

    const result = await ensureFreshStoreHours(supabase as never, {
      now: at('10:10'),
    })

    expect(result.skippedReason).toBe('fresh')
    expect(getStoreHoursMock).not.toHaveBeenCalled()
  })

  it('pulls and mirrors once the mirror went stale', async () => {
    const { supabase, writes } = makeSupabase({
      pulledAt: '2026-12-09T09:00:00.000Z',
      mirrorHours: { ...HOURS, sun: { open: '11:00', close: '21:00' } },
    })

    const result = await ensureFreshStoreHours(supabase as never, {
      now: at('10:20'),
    })

    expect(result).toEqual({ pulled: true, changed: true })
    expect(getStoreHoursMock).toHaveBeenCalledWith('merchant-1')
    expect(writes.filter((w) => w.table === 'store_settings')).toEqual([
      { table: 'store_settings', payload: { operating_hours: HOURS } },
    ])
  })

  it('gives up when Grab does not answer in time', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    getStoreHoursMock.mockImplementation(() => new Promise(() => {}))
    const { supabase } = makeSupabase({ pulledAt: null })

    const result = await ensureFreshStoreHours(supabase as never, {
      now: at('10:30'),
      timeoutMs: 5,
    })

    errorSpy.mockRestore()

    expect(result.pulled).toBe(false)
    expect(result.error).toBe('Grab store hours pull timed out')
  })

  it('does not hammer Grab right after a failed pull', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    getStoreHoursMock.mockRejectedValue(new Error('grab is down'))

    const first = await ensureFreshStoreHours(
      makeSupabase({ pulledAt: null }).supabase as never,
      { now: at('10:40') }
    )
    expect(first.error).toBe('grab is down')

    getStoreHoursMock.mockClear()
    const second = await ensureFreshStoreHours(
      makeSupabase({ pulledAt: null }).supabase as never,
      { now: at('10:40') }
    )
    errorSpy.mockRestore()

    expect(second.skippedReason).toBe('throttled')
    expect(getStoreHoursMock).not.toHaveBeenCalled()
  })
})
