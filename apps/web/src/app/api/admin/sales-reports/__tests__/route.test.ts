import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const requireAdmin = vi.hoisted(() => vi.fn())
vi.mock('@/lib/admin/require-admin', () => ({ requireAdmin }))

import { GET } from '../route'

type Row = { id: string; report_paid_at?: string; order_id?: string }
const tableRows: Record<string, Row[]> = {
  sales_report_paid_orders: [
    { id: 'cash', report_paid_at: '2026-12-13T15:59:59.999Z' },
    { id: 'qr', report_paid_at: '2026-12-13T16:00:00.000Z' },
    { id: 'other', report_paid_at: '2026-12-14T03:00:00.000Z' },
    { id: 'tomorrow', report_paid_at: '2026-12-14T16:00:00.000Z' },
  ],
  order_items: [
    { id: '1', order_id: 'cash' },
    { id: '2', order_id: 'qr' },
    { id: '3', order_id: 'other' },
  ],
  categories: [{ id: 'test-category' }],
  menu_items: [{ id: 'test-item' }],
}

function backend({ exactCount = true } = {}) {
  return {
    from: vi.fn((table: string) => {
      let rows = tableRows[table]
      const query = {
        select: () => query,
        gte: (_column: string, value: string) => {
          rows = rows.filter(row => row.report_paid_at! >= value)
          return query
        },
        lt: (_column: string, value: string) => {
          rows = rows.filter(row => row.report_paid_at! < value)
          return query
        },
        in: (_column: string, ids: string[]) => {
          rows = rows.filter(row => ids.includes(row.order_id!))
          return query
        },
        eq: () => query,
        order: () => query,
        range: (from: number) => Promise.resolve({
          data: rows.slice(from, from + 1), // emulate a lower server page cap
          count: exactCount ? rows.length : null,
          error: null,
        }),
      }
      return query
    }),
  }
}

const request = (url = '?preset=today') =>
  GET(new Request(`http://localhost/api/admin/sales-reports${url}`) as never)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-13T16:00:00.000Z'))
  requireAdmin.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('GET /api/admin/sales-reports', () => {
  it('returns all pages for Malaysia today and only the matching items', async () => {
    requireAdmin.mockResolvedValue({ supabase: backend() })
    const response = await request()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.orders.map((row: Row) => row.id)).toEqual(['qr', 'other'])
    expect(body.orderItems.map((row: Row) => row.id)).toEqual(['2', '3'])
  })

  it('uses a supplied single calendar day for a partially selected range', async () => {
    requireAdmin.mockResolvedValue({ supabase: backend() })
    const response = await request('?preset=custom&start=2026-12-13')
    expect(response.status).toBe(200)
    expect((await response.json()).orders).toEqual([tableRows.sales_report_paid_orders[0]])
  })

  it.each([
    '?preset=custom&start=2026-02-30',
    '?preset=custom&start=2026-12-14&end=2026-12-13',
  ])('rejects invalid custom dates before querying %s', async (params) => {
    const supabase = backend()
    requireAdmin.mockResolvedValue({ supabase })
    expect((await request(params)).status).toBe(400)
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('reports unavailable totals instead of silently truncating', async () => {
    requireAdmin.mockResolvedValue({ supabase: backend({ exactCount: false }) })
    expect((await request()).status).toBe(500)
  })
})
