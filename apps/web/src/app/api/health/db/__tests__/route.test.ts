import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { mockLimit, mockFrom } = vi.hoisted(() => {
  const mockLimit = vi.fn()
  const mockSelect = vi.fn(() => ({ limit: mockLimit }))
  const mockFrom = vi.fn(() => ({ select: mockSelect }))
  return { mockLimit, mockFrom }
})

vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => ({ from: mockFrom }),
}))

import { GET } from '../route'

describe('GET /api/health/db', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('returns 200 with a latency reading when the database answers', async () => {
    mockLimit.mockResolvedValue({ data: [], error: null })

    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(typeof body.latencyMs).toBe('number')
    expect(mockFrom).toHaveBeenCalledWith('store_branding')
  })

  it('returns 503 when the query reports an error', async () => {
    mockLimit.mockResolvedValue({
      data: null,
      error: { message: 'connection terminated' },
    })

    const res = await GET()
    const body = await res.json()

    expect(res.status).toBe(503)
    expect(body).toEqual({ ok: false, error: 'database unavailable' })
  })

  it('returns 503 instead of hanging when the query never settles', async () => {
    vi.useFakeTimers()
    mockLimit.mockReturnValue(new Promise(() => {}))

    const responsePromise = GET()
    await vi.advanceTimersByTimeAsync(5000)
    const res = await responsePromise
    const body = await res.json()

    expect(res.status).toBe(503)
    expect(body.ok).toBe(false)
  })
})
