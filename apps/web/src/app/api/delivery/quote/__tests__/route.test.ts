import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  createLalamoveClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ getAuthenticatedUser: mocks.getAuthenticatedUser }))
vi.mock('@/lib/lalamove/client', () => ({ createLalamoveClient: mocks.createLalamoveClient }))
vi.mock('@/lib/validators/env', () => ({
  env: {
    STORE_LATITUDE: 3.1,
    STORE_LONGITUDE: 101.5,
    STORE_ADDRESS: 'Mad Krapow, Shah Alam',
    LALAMOVE_API_KEY: 'key',
    LALAMOVE_API_SECRET: 'secret',
    LALAMOVE_ENV: 'sandbox',
    LALAMOVE_DEFAULT_STANDARD_SERVICE_TYPE: 'MOTORCYCLE',
  },
}))

import { POST } from '../route'

const QUOTATION = {
  quotationId: 'quote-1',
  stops: [{ stopId: 'pickup-1' }, { stopId: 'dropoff-1' }],
  priceBreakdown: { base: '5.00', total: '7.50', currency: 'MYR' },
  distance: { value: '3.2', unit: 'km' },
  serviceType: 'MOTORCYCLE',
  expiresAt: '2026-12-06T01:00:00Z',
}

function makeRequest(): Request {
  return new Request('http://localhost/api/delivery/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dropoff: { latitude: 3.2, longitude: 101.6, address: 'Customer address' },
    }),
  })
}

function setup(storeSettings: Record<string, unknown> | Record<string, unknown>[] | null) {
  const getQuotation = vi.fn().mockResolvedValue(QUOTATION)
  mocks.createLalamoveClient.mockReturnValue({ getQuotation })
  mocks.getAuthenticatedUser.mockResolvedValue({
    user: { id: 'user' },
    supabase: {
      from: () => ({
        select: () => ({
          order: () => ({
            limit: () => ({
              maybeSingle: async () => ({
                // A list stands in for several store_settings rows: the route
                // pins the oldest one, so the first entry must win.
                data: Array.isArray(storeSettings) ? storeSettings[0] : storeSettings,
                error: null,
              }),
            }),
          }),
        }),
      }),
    },
  })
  return { getQuotation }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('delivery quote availability gate', () => {
  it('refuses to quote while delivery is disabled', async () => {
    const { getQuotation } = setup({ delivery_enabled: false })

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'DELIVERY_DISABLED' })
    expect(getQuotation).not.toHaveBeenCalled()
  })

  it('quotes normally while delivery is enabled', async () => {
    const { getQuotation } = setup({ delivery_enabled: true })

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(200)
    expect(getQuotation).toHaveBeenCalledTimes(1)
    expect(await response.json()).toMatchObject({ success: true, quotationId: 'quote-1' })
  })

  it('treats a missing settings row as delivery enabled', async () => {
    const { getQuotation } = setup(null)

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(200)
    expect(getQuotation).toHaveBeenCalledTimes(1)
  })

  it('still requires authentication before quoting', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ user: null, supabase: null })

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(401)
    expect(mocks.createLalamoveClient).not.toHaveBeenCalled()
  })

  it('reads the oldest store_settings row, not the demo row', async () => {
    // Production carries a seed/demo row; the real profile was created first.
    const { getQuotation } = setup([
      { created_at: '2026-03-16T07:32:42Z', delivery_enabled: true },
      { created_at: '2026-03-16T07:36:03Z', delivery_enabled: false },
    ])

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(200)
    expect(getQuotation).toHaveBeenCalledTimes(1)
  })

  it('honours a disabled switch on the oldest row even when the demo row is on', async () => {
    const { getQuotation } = setup([
      { created_at: '2026-03-16T07:32:42Z', delivery_enabled: false },
      { created_at: '2026-03-16T07:36:03Z', delivery_enabled: true },
    ])

    const response = await POST(makeRequest() as never)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'DELIVERY_DISABLED' })
    expect(getQuotation).not.toHaveBeenCalled()
  })
})
