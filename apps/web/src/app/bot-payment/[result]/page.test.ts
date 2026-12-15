import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BotPaymentReturn from './page'

const h = vi.hoisted(() => ({ hosted: false, mode: 'production' }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('404') } }))
vi.mock('@/lib/bots/telegram-deployment', () => ({ telegramDeployment: () => h.hosted ? { mode: h.mode } : null }))

const render = async (result: string) => JSON.stringify(await BotPaymentReturn({ params: Promise.resolve({ result }) }))

describe('bot payment return', () => {
  beforeEach(() => { h.hosted = false; h.mode = 'production'; vi.stubGlobal('React', React) })
  afterEach(() => vi.unstubAllGlobals())

  it('does not declare payment success or disclose an order in the hosted return', async () => {
    h.hosted = true
    const html = await render('success')
    expect(html).toContain('Return to your order chat')
    expect(html).toContain('doesn’t confirm payment')
    expect(html).not.toMatch(/Test pickup|orderId|checkout\.stripe|receipt/i)
  })

  it('clearly labels hosted staging as a test', async () => {
    h.hosted = true
    h.mode = 'staging'
    expect(await render('success')).toContain('Test pickup')
  })

  it('explains that browser back is not cancellation', async () => {
    h.hosted = true
    h.mode = 'staging'
    const html = await render('back')
    expect(html).toContain('Test pickup')
    expect(html).toContain('doesn’t cancel an order')
  })

  it('404s on an unsupported action or disabled configuration', async () => {
    await expect(render('success')).rejects.toThrow('404')
    h.hosted = true
    await expect(render('unknown')).rejects.toThrow('404')
  })
})
