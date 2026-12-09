import { beforeEach, describe, expect, it, vi } from 'vitest'

const requireRoleMock = vi.fn()
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (req: unknown, roles: string[]) => requireRoleMock(req, roles),
}))

const revalidateTagMock = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag: revalidateTagMock }))

// GrabFood owns the schedule only outside mock mode; flip this per test.
const grabState = vi.hoisted(() => ({
  enabled: false,
  mock: false,
  merchantId: 'merchant-1' as string | null,
}))
vi.mock('@/lib/grabfood/guard', () => ({
  grabFoodRuntimeEnabled: () => grabState.enabled,
  isMock: () => grabState.mock,
  expectedGrabMerchantId: () => grabState.merchantId,
}))

const stageHoursUpdateMock = vi.fn()
const discardStagedHoursMock = vi.fn()
const readSyncStatusMock = vi.fn()
const ensureFreshStoreHoursMock = vi.fn()
const pushPendingHoursMock = vi.fn()
vi.mock('@/lib/grabfood/store-hours-sync', () => ({
  stageHoursUpdate: (...args: unknown[]) => stageHoursUpdateMock(...args),
  discardStagedHours: (...args: unknown[]) => discardStagedHoursMock(...args),
  readSyncStatus: (...args: unknown[]) => readSyncStatusMock(...args),
  ensureFreshStoreHours: (...args: unknown[]) =>
    ensureFreshStoreHoursMock(...args),
  pushPendingHours: (...args: unknown[]) => pushPendingHoursMock(...args),
}))

// Deferred work runs after the response; collect it so tests can await it.
const deferred = vi.hoisted(() => ({ tasks: [] as Array<() => Promise<void>> }))
vi.mock('@/lib/grabfood/schedule', () => ({
  scheduleAfterResponse: (task: () => Promise<void>) => {
    deferred.tasks.push(task)
  },
}))
vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => ({ kind: 'service' }),
}))

import { GET, PATCH } from '../route'

const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '23:00' },
  sat: { open: '11:00', close: '23:00' },
  sun: { open: '11:00', close: '22:00' },
}

const STORE_ROW = {
  id: 'store-settings-1',
  operating_hours: HOURS,
  updated_at: '2026-12-09T05:00:00.000Z',
}

function makeRequest(
  body?: unknown,
  init: { method?: string } = {}
): Request {
  return new Request('http://localhost/api/admin/operating-hours', {
    method: init.method ?? 'GET',
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }) as unknown as Request
}

interface StoreOptions {
  readError?: unknown
  updateError?: unknown
  missingRow?: boolean
  updateMisses?: boolean
}

function makeAuth(options: StoreOptions = {}) {
  const row: Record<string, unknown> = { ...STORE_ROW }
  const updates: Record<string, unknown>[] = []
  const tables: string[] = []
  let ordered = false

  const supabase = {
    from: (table: string) => {
      tables.push(table)
      if (table !== 'store_settings') {
        throw new Error(`unexpected table: ${table}`)
      }
      return {
        select: () => {
          const query = {
            // The route pins the oldest row so the demo row cannot hijack
            // the hours checkout enforces.
            order: () => {
              ordered = true
              return query
            },
            limit: () => query,
            maybeSingle: async () =>
              options.readError || options.missingRow
                ? { data: null, error: options.readError ?? null }
                : { data: { ...row }, error: null },
            single: async () =>
              options.readError || options.missingRow
                ? { data: null, error: options.readError ?? null }
                : { data: { ...row }, error: null },
          }
          return query
        },
        update: (payload: Record<string, unknown>) => {
          updates.push(payload)
          const query = {
            eq: () => query,
            select: () => query,
            maybeSingle: async () => {
              if (options.updateMisses) {
                return { data: null, error: null }
              }
              if (options.updateError) {
                return { data: null, error: options.updateError }
              }
              Object.assign(row, payload)
              return { data: { ...row }, error: null }
            },
          }
          return query
        },
      }
    },
  }

  return {
    user: { id: 'admin-user' },
    supabase,
    row,
    updates,
    tables,
    wasOrdered: () => ordered,
  }
}

const SYNC_STATUS = {
  pending: null,
  pendingAt: null,
  lastPulled: HOURS,
  lastPulledAt: '2026-12-09T04:55:00.000Z',
  lastPushed: HOURS,
  lastPushedAt: '2026-12-09T04:55:00.000Z',
  lastError: null,
  attempts: 0,
  pushesUsed: 1,
  pushLimit: 5,
  windowResetsAt: null,
}

beforeEach(() => {
  requireRoleMock.mockReset()
  revalidateTagMock.mockReset()
  stageHoursUpdateMock.mockReset()
  discardStagedHoursMock.mockReset()
  readSyncStatusMock.mockReset()
  ensureFreshStoreHoursMock.mockReset()
  pushPendingHoursMock.mockReset()
  deferred.tasks.length = 0
  grabState.enabled = false
  grabState.mock = false
  grabState.merchantId = 'merchant-1'
  readSyncStatusMock.mockResolvedValue(SYNC_STATUS)
  ensureFreshStoreHoursMock.mockResolvedValue({
    pulled: false,
    changed: false,
    skippedReason: 'fresh',
  })
  pushPendingHoursMock.mockResolvedValue({ pushed: true, errorReasons: [] })
})

describe('GET /api/admin/operating-hours', () => {
  it('requires an admin or manager', async () => {
    requireRoleMock.mockResolvedValue({
      error: new Response('Forbidden', { status: 403 }),
    })

    const res = await GET(makeRequest() as never)

    expect(res.status).toBe(403)
    expect(requireRoleMock).toHaveBeenCalledWith(expect.anything(), [
      'admin',
      'manager',
    ])
  })

  it('returns all seven days uncached, reading the oldest row', async () => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const res = await GET(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(data.hours).toEqual(HOURS)
    expect(data.source).toBe('store_settings')
    expect(data.sync).toBeNull()
    expect(auth.wasOrdered()).toBe(true)
    expect(readSyncStatusMock).not.toHaveBeenCalled()
  })

  it('reports Grab as the source, with its sync status', async () => {
    grabState.enabled = true
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const res = await GET(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.source).toBe('grabfood')
    expect(data.sync).toEqual(SYNC_STATUS)
    expect(readSyncStatusMock).toHaveBeenCalledWith(auth.supabase)
  })

  it('refreshes a stale Grab mirror before answering', async () => {
    // The scheduled sync runs only a few times a day, so the editor must not
    // show hours Grab changed an hour ago.
    grabState.enabled = true
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)
    ensureFreshStoreHoursMock.mockResolvedValue({ pulled: true, changed: true })

    const res = await GET(makeRequest() as never)

    expect(res.status).toBe(200)
    expect(ensureFreshStoreHoursMock).toHaveBeenCalledWith(auth.supabase)
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', {
      expire: 0,
    })
  })

  it('never asks Grab for hours while the store owns them', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    await GET(makeRequest() as never)

    expect(ensureFreshStoreHoursMock).not.toHaveBeenCalled()
  })

  it('treats mock mode as local, since a mock Grab has no schedule', async () => {
    grabState.enabled = true
    grabState.mock = true
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await GET(makeRequest() as never)
    const data = await res.json()

    expect(data.source).toBe('store_settings')
    expect(data.sync).toBeNull()
  })

  it('stays local when GrabFood is enabled without a verified outlet', async () => {
    // Staging would queue an edit no push can deliver (the cron 400s without a
    // merchant ID), so this must not claim Grab as the source.
    grabState.enabled = true
    grabState.merchantId = null
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await GET(makeRequest() as never)
    const data = await res.json()

    expect(data.source).toBe('store_settings')
    expect(data.sync).toBeNull()
  })

  it('returns 500 when the row cannot be read', async () => {
    requireRoleMock.mockResolvedValue(
      makeAuth({ readError: new Error('boom') })
    )

    const res = await GET(makeRequest() as never)

    expect(res.status).toBe(500)
  })
})

describe('PATCH /api/admin/operating-hours (store is its own source)', () => {
  it('saves normalized hours and drops the storefront cache', async () => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)
    const nextHours = { ...HOURS, wed: null }

    const res = await PATCH(
      makeRequest({ hours: nextHours }, { method: 'PATCH' }) as never
    )
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.success).toBe(true)
    expect(auth.updates[0]).toEqual({
      operating_hours: expect.objectContaining({ wed: null }),
    })
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', {
      expire: 0,
    })
    expect(stageHoursUpdateMock).not.toHaveBeenCalled()
  })

  it('rejects a day that closes before it opens', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await PATCH(
      makeRequest(
        { hours: { ...HOURS, mon: { open: '22:00', close: '11:00' } } },
        { method: 'PATCH' }
      ) as never
    )

    expect(res.status).toBe(400)
  })

  it('rejects a week with no open days', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())
    const closedWeek = Object.fromEntries(
      Object.keys(HOURS).map((day) => [day, null])
    )

    const res = await PATCH(
      makeRequest({ hours: closedWeek }, { method: 'PATCH' }) as never
    )
    const data = await res.json()

    expect(res.status).toBe(400)
    expect(JSON.stringify(data.details)).toContain('Keep at least one open day')
  })

  it('rejects a non-HH:MM time', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await PATCH(
      makeRequest(
        { hours: { ...HOURS, tue: { open: '9:00', close: '22:00' } } },
        { method: 'PATCH' }
      ) as never
    )

    expect(res.status).toBe(400)
  })

  it('saves a lunch and dinner split', async () => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)
    const split = {
      open: '11:00',
      close: '15:00',
      open2: '17:00',
      close2: '22:00',
    }

    const res = await PATCH(
      makeRequest(
        { hours: { ...HOURS, mon: split } },
        { method: 'PATCH' }
      ) as never
    )

    expect(res.status).toBe(200)
    expect(auth.updates[0]).toEqual({
      operating_hours: expect.objectContaining({
        mon: split,
      }),
    })
  })

  it('rejects a second window that starts before the first one closes', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await PATCH(
      makeRequest(
        {
          hours: {
            ...HOURS,
            mon: {
              open: '11:00',
              close: '15:00',
              open2: '14:00',
              close2: '18:00',
            },
          },
        },
        { method: 'PATCH' }
      ) as never
    )
    const data = await res.json()

    expect(res.status).toBe(400)
    expect(JSON.stringify(data.details)).toContain(
      'The second window cannot start before the first one closes'
    )
  })

  it('rejects half a second window', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    const res = await PATCH(
      makeRequest(
        {
          hours: {
            ...HOURS,
            mon: { open: '11:00', close: '15:00', open2: '17:00' },
          },
        },
        { method: 'PATCH' }
      ) as never
    )
    const data = await res.json()

    expect(res.status).toBe(400)
    expect(JSON.stringify(data.details)).toContain(
      'Set both times of the second window, or neither'
    )
  })

  it('does not revalidate when the update fails', async () => {
    requireRoleMock.mockResolvedValue(
      makeAuth({ updateError: new Error('boom') })
    )

    const res = await PATCH(
      makeRequest({ hours: HOURS }, { method: 'PATCH' }) as never
    )

    expect(res.status).toBe(500)
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/admin/operating-hours (Grab wins)', () => {
  it('stages the edit instead of writing the mirror checkout reads', async () => {
    grabState.enabled = true
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)
    const nextHours = { ...HOURS, sun: null }

    const res = await PATCH(
      makeRequest({ hours: nextHours }, { method: 'PATCH' }) as never
    )
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data).toEqual({
      success: true,
      applied: false,
      source: 'grabfood',
      pending: expect.objectContaining({ sun: null }),
    })
    expect(stageHoursUpdateMock).toHaveBeenCalledWith(
      auth.supabase,
      expect.objectContaining({ sun: null })
    )
    // Nothing customer-facing changed, so the mirror and its cache stay put.
    expect(auth.updates).toEqual([])
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })

  it('pushes the edit to Grab straight after the save', async () => {
    // The scheduled sync is a backstop, not the primary path: a save must reach
    // Grab without waiting for the next tick, and refresh the cache when it does.
    grabState.enabled = true
    requireRoleMock.mockResolvedValue(makeAuth())

    await PATCH(makeRequest({ hours: HOURS }, { method: 'PATCH' }) as never)

    expect(deferred.tasks).toHaveLength(1)
    await deferred.tasks[0]()

    expect(pushPendingHoursMock).toHaveBeenCalledWith({ kind: 'service' })
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', {
      expire: 0,
    })
  })

  it('leaves a failed push to the scheduled sync', async () => {
    grabState.enabled = true
    requireRoleMock.mockResolvedValue(makeAuth())
    pushPendingHoursMock.mockRejectedValue(new Error('grab is down'))

    await PATCH(makeRequest({ hours: HOURS }, { method: 'PATCH' }) as never)

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(deferred.tasks[0]()).resolves.toBeUndefined()
    errorSpy.mockRestore()

    expect(revalidateTagMock).not.toHaveBeenCalled()
  })

  it('discards a staged edit on request', async () => {
    grabState.enabled = true
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const res = await PATCH(
      makeRequest(
        { hours: HOURS, discard: true },
        { method: 'PATCH' }
      ) as never
    )
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.discarded).toBe(true)
    expect(discardStagedHoursMock).toHaveBeenCalledWith(auth.supabase)
    expect(stageHoursUpdateMock).not.toHaveBeenCalled()
  })

  it('still validates the schedule before staging it', async () => {
    grabState.enabled = true
    requireRoleMock.mockResolvedValue(makeAuth())
    const closedWeek = Object.fromEntries(
      Object.keys(HOURS).map((day) => [day, null])
    )

    const res = await PATCH(
      makeRequest({ hours: closedWeek }, { method: 'PATCH' }) as never
    )

    expect(res.status).toBe(400)
    expect(stageHoursUpdateMock).not.toHaveBeenCalled()
  })

  it('keeps the store on Grab hours when staging fails', async () => {
    grabState.enabled = true
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)
    stageHoursUpdateMock.mockRejectedValue(new Error('boom'))

    const res = await PATCH(
      makeRequest({ hours: HOURS }, { method: 'PATCH' }) as never
    )

    expect(res.status).toBe(500)
    expect(auth.updates).toEqual([])
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })
})
