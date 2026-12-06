import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getStatusMessage } from '../order-notifications'

describe('order-notifications allowlist', () => {
  it('fires for the five notify statuses', () => {
    expect(getStatusMessage('MK-001', 'preparing')).toMatch(/being prepared/)
    expect(getStatusMessage('MK-001', 'ready')).toMatch(/ready for/)
    expect(getStatusMessage('MK-001', 'picked_up')).toMatch(/picked up/)
    expect(getStatusMessage('MK-001', 'delivered')).toMatch(/delivered/)
    expect(getStatusMessage('MK-001', 'cancelled')).toMatch(/cancelled/)
  })

  it('suppresses pending/paid/accepted explicitly', () => {
    expect(getStatusMessage('MK-001', 'pending')).toBeNull()
    expect(getStatusMessage('MK-001', 'paid')).toBeNull()
    expect(getStatusMessage('MK-001', 'accepted')).toBeNull()
  })

  it('returns null for an unknown status without throwing', () => {
    expect(getStatusMessage('MK-001', 'mystery_status')).toBeNull()
    expect(getStatusMessage('MK-001', '')).toBeNull()
  })

  it('embeds the order number into the message', () => {
    expect(getStatusMessage('MK-007', 'delivered')).toContain('MK-007')
  })
})

describe('sendOrderStatusNotification', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  it('skips the order lookup when the caller already loaded the row', async () => {
    vi.doMock('@supabase/ssr', () => ({ createServerClient: vi.fn() }))
    vi.doMock('@/lib/bots/customer', () => ({
      getCustomerForOrder: vi.fn().mockResolvedValue({ telegram_id: '42', whatsapp_id: null }),
    }))
    const sendTelegram = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@/lib/bots/telegram', () => ({ sendTelegramMessage: sendTelegram }))
    vi.doMock('@/lib/bots/whatsapp', () => ({ sendWhatsAppTextMessage: vi.fn() }))

    const { sendOrderStatusNotification } = await import('../order-notifications')
    const { createServerClient } = await import('@supabase/ssr')

    await sendOrderStatusNotification('order-1', 'ready', {
      order_number: 'MK-1',
      source: 'telegram',
    })

    expect(createServerClient).not.toHaveBeenCalled()
    expect(sendTelegram).toHaveBeenCalledWith('42', expect.stringContaining('MK-1'))
  })

  it('falls back to the order lookup when no row is supplied', async () => {
    const single = vi.fn().mockResolvedValue({
      data: { order_number: 'MK-2', source: 'telegram' },
      error: null,
    })
    const eq = vi.fn(() => ({ single }))
    const select = vi.fn(() => ({ eq }))
    const from = vi.fn(() => ({ select }))
    vi.doMock('@supabase/ssr', () => ({ createServerClient: vi.fn(() => ({ from })) }))
    vi.doMock('@/lib/bots/customer', () => ({
      getCustomerForOrder: vi.fn().mockResolvedValue({ telegram_id: '42', whatsapp_id: null }),
    }))
    const sendTelegram = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@/lib/bots/telegram', () => ({ sendTelegramMessage: sendTelegram }))
    vi.doMock('@/lib/bots/whatsapp', () => ({ sendWhatsAppTextMessage: vi.fn() }))

    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-2', 'ready')

    expect(from).toHaveBeenCalledWith('orders')
    expect(select).toHaveBeenCalledWith('order_number, source')
    expect(sendTelegram).toHaveBeenCalledWith('42', expect.stringContaining('MK-2'))
  })

  it('returns early for a non-bot order without sending anything', async () => {
    vi.doMock('@supabase/ssr', () => ({ createServerClient: vi.fn() }))
    const getCustomer = vi.fn()
    vi.doMock('@/lib/bots/customer', () => ({ getCustomerForOrder: getCustomer }))
    const sendTelegram = vi.fn()
    vi.doMock('@/lib/bots/telegram', () => ({ sendTelegramMessage: sendTelegram }))
    const sendWhatsApp = vi.fn()
    vi.doMock('@/lib/bots/whatsapp', () => ({ sendWhatsAppTextMessage: sendWhatsApp }))

    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-3', 'ready', {
      order_number: 'MK-3',
      source: 'web',
    })

    expect(getCustomer).not.toHaveBeenCalled()
    expect(sendTelegram).not.toHaveBeenCalled()
    expect(sendWhatsApp).not.toHaveBeenCalled()
  })

  it('returns early for a status that is not customer-facing', async () => {
    vi.doMock('@supabase/ssr', () => ({ createServerClient: vi.fn() }))
    const getCustomer = vi.fn()
    vi.doMock('@/lib/bots/customer', () => ({ getCustomerForOrder: getCustomer }))

    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-4', 'paid', {
      order_number: 'MK-4',
      source: 'telegram',
    })

    expect(getCustomer).not.toHaveBeenCalled()
  })
})

describe('sendOrderStatusNotification', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  function mockDeps() {
    const from = vi.fn()
    vi.doMock('@supabase/ssr', () => ({ createServerClient: () => ({ from }) }))
    const getCustomerForOrder = vi.fn().mockResolvedValue(null)
    vi.doMock('@/lib/bots/customer', () => ({ getCustomerForOrder }))
    const sendTelegramMessage = vi.fn()
    vi.doMock('@/lib/bots/telegram', () => ({ sendTelegramMessage }))
    const sendWhatsAppTextMessage = vi.fn()
    vi.doMock('@/lib/bots/whatsapp', () => ({ sendWhatsAppTextMessage }))
    return { from, getCustomerForOrder, sendTelegramMessage, sendWhatsAppTextMessage }
  }

  it('skips the order lookup when the caller passes the row', async () => {
    const { from, getCustomerForOrder } = mockDeps()
    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-1', 'ready', {
      order_number: 'MK-1',
      source: 'web',
    })

    expect(from).not.toHaveBeenCalled()
    expect(getCustomerForOrder).not.toHaveBeenCalled()
  })

  it('falls back to loading the order when no row is passed', async () => {
    const { from } = mockDeps()
    from.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: { order_number: 'MK-1', source: 'web' },
            error: null,
          }),
        }),
      }),
    })
    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-1', 'ready')

    expect(from).toHaveBeenCalledWith('orders')
  })

  it('returns before the customer lookup for non-bot orders', async () => {
    const { getCustomerForOrder } = mockDeps()
    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-1', 'ready', {
      order_number: 'MK-1',
      source: 'web',
    })

    expect(getCustomerForOrder).not.toHaveBeenCalled()
  })

  it('returns before the order lookup for a status that is not notifyable', async () => {
    const { from } = mockDeps()
    const { sendOrderStatusNotification } = await import('../order-notifications')

    await sendOrderStatusNotification('order-1', 'pending', {
      order_number: 'MK-1',
      source: 'telegram',
    })

    expect(from).not.toHaveBeenCalled()
  })
})
