import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin/require-admin'
import { isReportCalendarDate, salesReportRange } from '@/lib/reports/sales-report'
import { z } from 'zod'

const date = z.string().refine(isReportCalendarDate)
const salesReportQuerySchema = z.object({
  preset: z.enum([
    'today', 'yesterday', 'last7days', 'last30days', 'thisWeek', 'thisMonth', 'custom',
  ]).optional().default('last7days'),
  start: date.optional(),
  end: date.optional(),
}).refine(({ preset, start, end }) => preset !== 'custom' || !start || !end || start <= end)

const PAGE_SIZE = 500
const ITEM_ORDER_BATCH = 100
type Page<T> = {
  data: T[] | null
  count: number | null
  error: { message: string } | null
}

// A report/CSV must not present a default PostgREST row cap as the actual total.
async function fetchAll<T extends { id: string }>(
  query: (from: number, to: number) => PromiseLike<Page<T>>,
): Promise<T[]> {
  const rows: T[] = []
  const seen = new Set<string>()
  let expected: number | null = null
  while (expected === null || rows.length < expected) {
    const page = await query(rows.length, rows.length + PAGE_SIZE - 1)
    if (page.error) throw Error(page.error.message)
    if (page.count === null || !page.data || (expected !== null && page.count !== expected)) {
      throw Error('Report changed while loading. Refresh to try again.')
    }
    expected = page.count
    if (rows.length + page.data.length > expected || (!page.data.length && rows.length < expected)) {
      throw Error('Incomplete report result. Refresh to try again.')
    }
    for (const row of page.data) {
      if (seen.has(row.id)) throw Error('Report changed while loading. Refresh to try again.')
      seen.add(row.id)
      rows.push(row)
    }
  }
  return rows
}

export async function GET(req: NextRequest) {
  try {
    const result = await requireAdmin(req)
    if ('error' in result) return result.error
    const { supabase } = result

    const { searchParams } = new URL(req.url)
    const parsed = salesReportQuerySchema.safeParse({
      preset: searchParams.get('preset') ?? undefined,
      start: searchParams.get('start') ?? undefined,
      end: searchParams.get('end') ?? undefined,
    })
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid report date range' }, { status: 400 })
    }

    const { preset, start, end } = parsed.data
    const { startISO, endISOExclusive } = salesReportRange(preset, new Date(), start, end)
    const orders = await fetchAll((from, to) => supabase
      .from('sales_report_paid_orders')
      .select('*', { count: 'exact' })
      .gte('report_paid_at', startISO)
      .lt('report_paid_at', endISOExclusive)
      .order('report_paid_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to))
    const orderIds = orders.map((order) => order.id)
    const orderItems: Record<string, unknown>[] = []
    for (let offset = 0; offset < orderIds.length; offset += ITEM_ORDER_BATCH) {
      orderItems.push(...await fetchAll((from, to) => supabase
        .from('order_items')
        .select('*', { count: 'exact' })
        .in('order_id', orderIds.slice(offset, offset + ITEM_ORDER_BATCH))
        .order('id')
        .range(from, to)))
    }

    const [categories, menuItems] = await Promise.all([
      fetchAll((from, to) => supabase.from('categories')
        .select('id, name', { count: 'exact' }).eq('is_active', true).order('id').range(from, to)),
      fetchAll((from, to) => supabase.from('menu_items')
        .select('id, category_id, name', { count: 'exact' }).order('id').range(from, to)),
    ])

    return NextResponse.json({ orders, orderItems, categories, menuItems })
  } catch (error) {
    console.error('[Sales Reports] Error:', error)
    return NextResponse.json(
      { error: 'Sales report could not be loaded. Refresh to try again.' },
      { status: 500 },
    )
  }
}
