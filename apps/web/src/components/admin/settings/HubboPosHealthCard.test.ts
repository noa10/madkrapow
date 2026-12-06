import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HubboPosHealthSummary, type HubboPosHealth } from './HubboPosHealthCard'

/**
 * The repo has no DOM test stack, so the summary is rendered to static HTML
 * with `react-dom/server` and asserted as text — the same approach as the
 * other admin component tests.
 */

function makeHealth(overrides: Partial<HubboPosHealth> = {}): HubboPosHealth {
  return {
    enabled: true,
    healthStatus: 'healthy',
    circuitState: 'closed',
    pendingQueue: 0,
    lastSyncAt: '2026-12-07T03:00:00Z',
    lastError: null,
    lastErrorAt: null,
    ...overrides,
  }
}

function render(overrides: Partial<HubboPosHealth> = {}): string {
  return renderToStaticMarkup(
    createElement(HubboPosHealthSummary, { health: makeHealth(overrides) })
  )
}

describe('HubboPosHealthSummary', () => {
  it('renders nothing while the integration is disabled', () => {
    expect(
      render({ enabled: false, healthStatus: 'unhealthy', lastError: 'boom' })
    ).toBe('')
  })

  it('summarises a healthy sync', () => {
    const html = render()

    expect(html).toContain('HubboPOS sync')
    expect(html).toContain('healthy')
    expect(html).toContain('closed')
    expect(html).toContain('Pending queue')
    expect(html).toContain('Last sync')
    expect(html).not.toContain('Last sync error')
  })

  it('surfaces the last sync error and an open circuit', () => {
    const html = render({
      healthStatus: 'unhealthy',
      circuitState: 'open',
      lastError: '401 Unauthorized from HubboPOS',
      lastErrorAt: '2026-12-07T02:55:00Z',
    })

    expect(html).toContain('unhealthy')
    expect(html).toContain('open')
    expect(html).toContain('Last sync error')
    expect(html).toContain('401 Unauthorized from HubboPOS')
  })

  it('shows the pending queue backlog', () => {
    expect(render({ pendingQueue: 7 })).toContain('7')
  })

  it('falls back to neutral labels for unknown states', () => {
    const html = render({ healthStatus: 'unknown', circuitState: 'weird' })

    expect(html).toContain('unknown')
    expect(html).toContain('weird')
  })
})
