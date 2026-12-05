import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const requireRoleMock = vi.fn()
vi.mock('@/lib/admin/require-role', () => ({
  requireRole: (req: unknown, roles: string[]) => requireRoleMock(req, roles),
}))

const revalidateTagMock = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag: revalidateTagMock }))

import { GET, PATCH } from '../route'

const STORE_ROW = {
  id: 'store-settings-1',
  pickup_enabled: true,
  delivery_enabled: true,
}

function makeRequest(
  body?: unknown,
  init: { method?: string; rawBody?: string } = {}
): Request {
  const method = init.method ?? 'GET'
  return new Request('http://localhost/api/admin/fulfilment-settings', {
    method,
    body:
      init.rawBody !== undefined
        ? init.rawBody
        : body === undefined
          ? undefined
          : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }) as unknown as Request
}

interface StoreOptions {
  readError?: unknown
  updateError?: unknown
  missingRow?: boolean
  /** Simulates the concurrent-guard filter matching no row. */
  guardMisses?: boolean
}

function makeAuth(initial: Record<string, unknown> = STORE_ROW, options: StoreOptions = {}) {
  const row: Record<string, unknown> = { ...initial }
  const updates: Record<string, unknown>[] = []

  const supabase = {
    from: (table: string) => {
      if (table !== 'store_settings') {
        throw new Error(`unexpected table: ${table}`)
      }
      return {
        select: () => {
          const query = {
            // The route pins the oldest row so a second (demo) store_settings
            // row cannot hijack the fulfilment switches.
            order: () => query,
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
            not: () => query,
            select: () => query,
            maybeSingle: async () => {
              if (options.guardMisses) {
                return { data: null, error: null }
              }
              if (options.updateError) {
                return { data: null, error: options.updateError }
              }
              Object.assign(row, payload)
              return { data: { ...row }, error: null }
            },
            single: async () => {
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

  return { user: { id: 'admin-user' }, supabase, row, updates }
}

beforeEach(() => {
  requireRoleMock.mockReset()
  revalidateTagMock.mockReset()
})

describe('GET /api/admin/fulfilment-settings', () => {
  it('returns the current switches with no-store', async () => {
    requireRoleMock.mockResolvedValue(makeAuth({ ...STORE_ROW, delivery_enabled: false }))

    const response = await GET(makeRequest() as never)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(requireRoleMock).toHaveBeenCalledWith(expect.anything(), ['admin'])
    expect(body).toEqual({ pickup_enabled: true, delivery_enabled: false })
  })

  it('treats unset switches as enabled', async () => {
    requireRoleMock.mockResolvedValue(
      makeAuth({ id: 'store-settings-1', pickup_enabled: null, delivery_enabled: null })
    )

    const response = await GET(makeRequest() as never)

    expect(await response.json()).toEqual({ pickup_enabled: true, delivery_enabled: true })
  })

  it('rejects non-admins with the requireRole response', async () => {
    requireRoleMock.mockResolvedValue({
      error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    })

    const response = await GET(makeRequest() as never)

    expect(response.status).toBe(403)
  })

  it('returns 500 when the settings row cannot be read', async () => {
    requireRoleMock.mockResolvedValue(makeAuth(STORE_ROW, { readError: { message: 'boom' } }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await GET(makeRequest() as never)

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Failed to load fulfilment settings',
    })
  })
})

describe('PATCH /api/admin/fulfilment-settings', () => {
  it('updates only the provided switch and drops the storefront cache', async () => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const response = await PATCH(
      makeRequest({ delivery_enabled: false }, { method: 'PATCH' }) as never
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(auth.updates).toEqual([{ delivery_enabled: false }])
    expect(body).toEqual({
      success: true,
      settings: { pickup_enabled: true, delivery_enabled: false },
    })
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', { expire: 0 })
  })

  it('re-enables delivery after it was switched off', async () => {
    const auth = makeAuth({ ...STORE_ROW, delivery_enabled: false })
    requireRoleMock.mockResolvedValue(auth)

    const response = await PATCH(
      makeRequest({ delivery_enabled: true }, { method: 'PATCH' }) as never
    )

    expect(response.status).toBe(200)
    expect((await response.json()).settings.delivery_enabled).toBe(true)
  })

  it('refuses to switch both fulfilment methods off', async () => {
    const auth = makeAuth({ ...STORE_ROW, delivery_enabled: false })
    requireRoleMock.mockResolvedValue(auth)

    const response = await PATCH(
      makeRequest({ pickup_enabled: false }, { method: 'PATCH' }) as never
    )
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toMatchObject({ code: 'FULFILMENT_DISABLED' })
    expect(auth.updates).toEqual([])
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })

  const invalidCases: Array<[string, Record<string, unknown>]> = [
    ['non-boolean delivery', { delivery_enabled: 'no' }],
    ['non-boolean pickup', { pickup_enabled: 0 }],
    ['unknown key', { kitchen_lead_minutes: 30 }],
  ]

  it.each(invalidCases)('rejects %s', async (_label, body) => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const response = await PATCH(makeRequest(body, { method: 'PATCH' }) as never)

    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('Invalid request')
    expect(auth.updates).toEqual([])
  })

  it('rejects an empty patch', async () => {
    const auth = makeAuth()
    requireRoleMock.mockResolvedValue(auth)

    const response = await PATCH(makeRequest({}, { method: 'PATCH' }) as never)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ success: false, error: 'No fields to update' })
  })

  it('rejects malformed JSON', async () => {
    requireRoleMock.mockResolvedValue(makeAuth())

    const response = await PATCH(
      makeRequest(undefined, { method: 'PATCH', rawBody: '{not json' }) as never
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ success: false, error: 'Invalid JSON body' })
  })

  it('rejects non-admins before touching the database', async () => {
    requireRoleMock.mockResolvedValue({
      error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    })

    const response = await PATCH(
      makeRequest({ delivery_enabled: false }, { method: 'PATCH' }) as never
    )

    expect(response.status).toBe(403)
  })

  it('returns 500 when the update fails', async () => {
    requireRoleMock.mockResolvedValue(
      makeAuth(STORE_ROW, { updateError: { message: 'write failed' } })
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await PATCH(
      makeRequest({ delivery_enabled: false }, { method: 'PATCH' }) as never
    )

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Failed to update fulfilment settings',
    })
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })

  it('returns 409 when a concurrent toggle turns the other method off first', async () => {
    // The read saw pickup on, but by the time the guarded UPDATE runs the other
    // admin has already switched pickup off, so the filter matches no row.
    requireRoleMock.mockResolvedValue(
      makeAuth(STORE_ROW, { guardMisses: true })
    )

    const response = await PATCH(
      makeRequest({ delivery_enabled: false }, { method: 'PATCH' }) as never
    )

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'FULFILMENT_DISABLED' })
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })
})
