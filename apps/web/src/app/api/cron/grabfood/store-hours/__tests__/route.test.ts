import { beforeEach, describe, expect, it, vi } from 'vitest'

const envState = vi.hoisted(() => ({
  CRON_SECRET: 'cron-secret',
  GRABFOOD_MERCHANT_ID: 'merchant-1' as string | undefined,
}))
vi.mock('@/lib/validators/env', () => ({ env: envState }))

const revalidateTagMock = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag: revalidateTagMock }))

vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => ({ from: vi.fn(), rpc: vi.fn() }),
}))

const grabState = vi.hoisted(() => ({
  disabled: null as null | { ok: false; status: number; error: string },
}))
vi.mock('@/lib/grabfood/guard', () => ({
  requireGrabFoodEnabled: () => grabState.disabled,
}))

const pullStoreHoursMock = vi.fn()
const pushPendingHoursMock = vi.fn()
vi.mock('@/lib/grabfood/store-hours-sync', () => ({
  pullStoreHours: (...args: unknown[]) => pullStoreHoursMock(...args),
  pushPendingHours: (...args: unknown[]) => pushPendingHoursMock(...args),
}))

const GrabFoodApiErrorMock = vi.hoisted(() => {
  return class GrabFoodApiError extends Error {
    readonly status: number
    readonly path: string
    constructor(message: string, status: number, path: string) {
      super(message)
      this.status = status
      this.path = path
    }
  }
})
vi.mock('@/lib/grabfood/client', () => ({
  GrabFoodApiError: GrabFoodApiErrorMock,
}))

import { POST } from '../route'

const HOURS = {
  mon: { open: '11:00', close: '22:00' },
  tue: { open: '11:00', close: '22:00' },
  wed: { open: '11:00', close: '22:00' },
  thu: { open: '11:00', close: '22:00' },
  fri: { open: '11:00', close: '23:00' },
  sat: { open: '11:00', close: '23:00' },
  sun: null,
}

function makeRequest(secret = 'cron-secret'): Request {
  return new Request('http://localhost/api/cron/grabfood/store-hours', {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
  }) as unknown as Request
}

const PULL_OK = {
  hours: HOURS,
  warnings: [],
  changed: true,
  pendingApplied: false,
  discardedPending: false,
}
const PUSH_OK = { pushed: true, errorReasons: [], hours: HOURS }

beforeEach(() => {
  revalidateTagMock.mockReset()
  pullStoreHoursMock.mockReset()
  pushPendingHoursMock.mockReset()
  grabState.disabled = null
  envState.CRON_SECRET = 'cron-secret'
  envState.GRABFOOD_MERCHANT_ID = 'merchant-1'
  pullStoreHoursMock.mockResolvedValue(PULL_OK)
  pushPendingHoursMock.mockResolvedValue(PUSH_OK)
})

describe('POST /api/cron/grabfood/store-hours', () => {
  it('rejects a request without the cron secret', async () => {
    const res = await POST(makeRequest('wrong') as never)

    expect(res.status).toBe(401)
    expect(pullStoreHoursMock).not.toHaveBeenCalled()
  })

  it('rejects everything while the integration is disabled', async () => {
    grabState.disabled = { ok: false, status: 409, error: 'disabled' }

    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data).toEqual({
      pulled: false,
      pushed: false,
      skipped: true,
      reason: 'disabled',
    })
  })

  it('refuses to sync without a verified merchant id', async () => {
    envState.GRABFOOD_MERCHANT_ID = undefined

    const res = await POST(makeRequest() as never)

    expect(res.status).toBe(400)
    expect(pullStoreHoursMock).not.toHaveBeenCalled()
  })

  it('pulls Grab hours, pushes the staged edit and drops the cache', async () => {
    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.pulled).toBe(true)
    expect(data.pushed).toBe(true)
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', {
      expire: 0,
    })
  })

  it('does not drop the cache when nothing moved', async () => {
    pullStoreHoursMock.mockResolvedValue({ ...PULL_OK, changed: false })
    pushPendingHoursMock.mockResolvedValue({
      pushed: false,
      errorReasons: [],
      skippedReason: 'nothing pending',
    })

    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(data.pushed).toBe(false)
    expect(data.skippedReason).toBe('nothing pending')
    expect(revalidateTagMock).not.toHaveBeenCalled()
  })

  it('drops the cache when a staged edit was confirmed or dropped', async () => {
    pullStoreHoursMock.mockResolvedValue({
      ...PULL_OK,
      changed: false,
      pendingApplied: true,
    })
    pushPendingHoursMock.mockResolvedValue({
      pushed: false,
      errorReasons: [],
      skippedReason: 'nothing pending',
    })

    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(data.pendingApplied).toBe(true)
    expect(revalidateTagMock).toHaveBeenCalledWith('store-settings', {
      expire: 0,
    })
  })

  it('still pushes when the pull failed', async () => {    pullStoreHoursMock.mockRejectedValue(new Error('Grab is down'))

    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(200)
    expect(data.pulled).toBe(false)
    expect(data.pullError).toBe('Grab is down')
    expect(data.pushed).toBe(true)
    expect(pushPendingHoursMock).toHaveBeenCalled()
  })

  it('answers 502 when both directions failed', async () => {
    pullStoreHoursMock.mockRejectedValue(new Error('Grab is down'))
    pushPendingHoursMock.mockRejectedValue(new Error('Push failed'))

    const res = await POST(makeRequest() as never)

    expect(res.status).toBe(502)
  })

  it('answers 502 when the push was rejected', async () => {
    pushPendingHoursMock.mockRejectedValue(
      new GrabFoodApiErrorMock('bad hours', 400, '/opening-hours')
    )

    const res = await POST(makeRequest() as never)
    const data = await res.json()

    expect(res.status).toBe(502)
    expect(data.pushed).toBe(false)
  })

  it('treats Grab’s ongoing-order 409 as a retryable no-op', async () => {
    pushPendingHoursMock.mockRejectedValue(
      new GrabFoodApiErrorMock('ongoing order', 409, '/opening-hours')
    )

    const res = await POST(makeRequest() as never)

    expect(res.status).toBe(502)
  })
})
