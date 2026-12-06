import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const { getServerClient, envState } = vi.hoisted(() => ({
  getServerClient: vi.fn(),
  envState: { HUBBOPOS_ENABLED: false },
}))
vi.mock('@/lib/supabase/server', () => ({ getServerClient }))
vi.mock('@/lib/validators/env', () => ({ env: envState }))

import {
  HubboPosHealthSummary,
  loadHubboPosHealth,
  type HubboPosHealth,
} from './HubboPosHealthCard'

/**
 * The repo has no DOM test stack, so the summary is rendered to static HTML
 * with `react-dom/server` and asserted as text — the same approach as the
 * other admin component tests.
 */

function makeHealth(overrides: Partial<HubboPosHealth> = {}): HubboPosHealth {
  return {
    enabled: true,
    settingsEnabled: true,
    envEnabled: false,
    healthStatus: 'healthy',
    circuitState: 'closed',
    pendingQueue: 0,
    lastSyncAt: '2026-12-07T03:00:00Z',
    lastError: null,
    lastErrorAt: null,
    unavailableReason: null,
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
      render({
        enabled: false,
        settingsEnabled: false,
        healthStatus: 'unhealthy',
        lastError: 'boom',
      })
    ).toBe('')
  })

  it('summarises a healthy sync with MYT timestamps', () => {
    const html = render()

    expect(html).toContain('HubboPOS sync')
    expect(html).toContain('healthy')
    expect(html).toContain('closed')
    expect(html).toContain('Pending queue')
    expect(html).toContain('Last sync')
    expect(html).toContain('2026-12-07 11:00 MYT')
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
    expect(html).toContain('2026-12-07 10:55 MYT')
  })

  it('shows the pending queue backlog', () => {
    expect(render({ pendingQueue: 7 })).toContain('7')
  })

  it('marks an unreadable queue count instead of reporting zero', () => {
    const html = render({ pendingQueue: null })

    expect(html).toContain('Pending queue count unavailable')
    expect(html).not.toContain('>0<')
  })

  it('renders an explicit unavailable state when settings cannot be read', () => {
    const html = render({
      enabled: false,
      settingsEnabled: false,
      unavailableReason: 'permission denied for table store_settings',
    })

    expect(html).toContain('Health unavailable')
    expect(html).toContain('permission denied for table store_settings')
  })

  it('warns when the env flag is on but the DB flag is off', () => {
    const html = render({ enabled: true, settingsEnabled: false, envEnabled: true })

    expect(html).toContain('HUBBOPOS_ENABLED is on')
    expect(html).toContain('match no rows')
  })

  it('falls back to neutral labels for unknown states', () => {
    const html = render({ healthStatus: 'unknown', circuitState: 'weird' })

    expect(html).toContain('unknown')
    expect(html).toContain('weird')
  })
})

const SETTINGS_ROW = {
  hubbo_pos_enabled: true,
  hubbo_pos_health_status: 'degraded',
  hubbo_pos_circuit_state: 'half_open',
  hubbo_pos_last_sync_at: '2026-12-07T03:00:00Z',
  hubbo_pos_last_error: null,
  hubbo_pos_last_error_at: null,
}

type SettingsResult = { data: unknown; error: { message: string } | null }
type QueueResult = { count: number | null; error: { message: string } | null }

function settingsBuilder(result: SettingsResult) {
  const builder = {
    select: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn(async () => result),
  }
  builder.select.mockReturnValue(builder)
  builder.order.mockReturnValue(builder)
  builder.limit.mockReturnValue(builder)
  return builder
}

function queueBuilder(result: QueueResult) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(async () => result),
  }
  builder.select.mockReturnValue(builder)
  return builder
}

function setup(
  options: { settings?: SettingsResult; queue?: QueueResult } = {}
) {
  const settings = settingsBuilder(
    options.settings ?? { data: SETTINGS_ROW, error: null }
  )
  const queue = queueBuilder(options.queue ?? { count: 0, error: null })
  const from = vi.fn((table: string) =>
    table === 'store_settings' ? settings : queue
  )
  getServerClient.mockResolvedValue({ from })
  return { settings, queue }
}

describe('loadHubboPosHealth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    envState.HUBBOPOS_ENABLED = false
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('reads the oldest store_settings row and maps the health columns', async () => {
    const { settings } = setup({ queue: { count: 4, error: null } })

    const health = await loadHubboPosHealth()

    expect(settings.order).toHaveBeenCalledWith('created_at', { ascending: true })
    expect(health).toMatchObject({
      enabled: true,
      settingsEnabled: true,
      envEnabled: false,
      healthStatus: 'degraded',
      circuitState: 'half_open',
      pendingQueue: 4,
      lastSyncAt: '2026-12-07T03:00:00Z',
      unavailableReason: null,
    })
  })

  it('surfaces a settings read failure instead of treating it as disabled', async () => {
    setup({
      settings: { data: null, error: { message: 'permission denied' } },
      queue: { count: 3, error: null },
    })

    const health = await loadHubboPosHealth()

    expect(health.unavailableReason).toBe('permission denied')
    expect(health.pendingQueue).toBe(3)
    expect(console.error).toHaveBeenCalledWith(
      '[HubboPosHealthCard] Failed to load store settings:',
      'permission denied'
    )
  })

  it('reports an unreadable queue count as null, not zero', async () => {
    setup({ queue: { count: null, error: { message: 'count failed' } } })

    const health = await loadHubboPosHealth()

    expect(health.pendingQueue).toBeNull()
    expect(console.error).toHaveBeenCalledWith(
      '[HubboPosHealthCard] Failed to count pending queue:',
      'count failed'
    )
  })

  it('shows the card when the env flag is on but the DB flag is off', async () => {
    envState.HUBBOPOS_ENABLED = true
    setup({
      settings: {
        data: { ...SETTINGS_ROW, hubbo_pos_enabled: false },
        error: null,
      },
    })

    const health = await loadHubboPosHealth()

    expect(health.enabled).toBe(true)
    expect(health.envEnabled).toBe(true)
    expect(health.settingsEnabled).toBe(false)
  })
})
