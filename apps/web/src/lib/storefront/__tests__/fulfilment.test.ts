import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  FULFILMENT_ENABLED,
  getFulfilmentSettings,
  normalizeFulfilment,
} from '@/lib/storefront/fulfilment'

function makeClient(result: { data: unknown; error: unknown }) {  const chain = {
    select: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  }
  return { from: vi.fn(() => chain), chain }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('normalizeFulfilment', () => {
  it('treats missing values as enabled', () => {
    expect(normalizeFulfilment(null)).toEqual(FULFILMENT_ENABLED)
    expect(normalizeFulfilment({})).toEqual(FULFILMENT_ENABLED)
    expect(normalizeFulfilment({ pickup_enabled: null, delivery_enabled: null })).toEqual(
      FULFILMENT_ENABLED
    )
  })

  it('only an explicit false disables a method', () => {
    expect(normalizeFulfilment({ delivery_enabled: false })).toEqual({
      pickup_enabled: true,
      delivery_enabled: false,
    })
  })
})

describe('getFulfilmentSettings', () => {
  it('pins the oldest store_settings row', async () => {
    const client = makeClient({ data: { pickup_enabled: false, delivery_enabled: true }, error: null })

    const settings = await getFulfilmentSettings(client as unknown as SupabaseClient)

    expect(settings).toEqual({ pickup_enabled: false, delivery_enabled: true })
    expect(client.chain.order).toHaveBeenCalledWith('created_at', { ascending: true })
    expect(client.chain.limit).toHaveBeenCalledWith(1)
  })

  it('reads as enabled without a client', async () => {
    await expect(getFulfilmentSettings(null)).resolves.toEqual(FULFILMENT_ENABLED)
  })

  it('reads as enabled when the query fails', async () => {
    const client = makeClient({ data: null, error: { message: 'boom' } })

    await expect(
      getFulfilmentSettings(client as unknown as SupabaseClient)
    ).resolves.toEqual(FULFILMENT_ENABLED)
  })

  it('reads as enabled when there is no row', async () => {
    const client = makeClient({ data: null, error: null })

    await expect(
      getFulfilmentSettings(client as unknown as SupabaseClient)
    ).resolves.toEqual(FULFILMENT_ENABLED)
  })
})
