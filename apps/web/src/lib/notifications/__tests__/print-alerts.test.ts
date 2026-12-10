import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockEnv, mockSendEmail } = vi.hoisted(() => ({
  mockEnv: {
    RESEND_API_KEY: 're_test',
    ADMIN_EMAIL: 'alerts@madkrapow.com',
  } as Record<string, unknown>,
  mockSendEmail: vi.fn(
    async (_payload: { to: string; subject: string; html: string; text: string }) => true,
  ),
}))

vi.mock('@/lib/validators/env', () => ({ env: mockEnv }))
vi.mock('../shipping-emails', () => ({ sendEmail: mockSendEmail }))

import { sendPrintHealthAlert } from '../print-alerts'

const metrics = {
  since: '2026-12-10T00:00:00Z',
  generated_at: '2026-12-10T01:00:00Z',
  jobs: { pending: 4, printing: 1, printed: 20, failed: 2 },
  events: { claimed: 30, printed: 24, ack_failed: 1, lease_expired: 2, retried: 3 },
  oldest_pending_age_seconds: 600,
  stuck_leases: 1,
}

beforeEach(() => {
  vi.clearAllMocks()
  mockEnv.RESEND_API_KEY = 're_test'
  mockEnv.ADMIN_EMAIL = 'alerts@madkrapow.com'
})

describe('sendPrintHealthAlert', () => {
  it('escapes alert text and links to the dashboard', async () => {
    const result = await sendPrintHealthAlert(metrics, {
      healthy: false,
      alerts: ['Printer offline <script>alert("x")</script>'],
    })

    expect(result).toBe('sent')
    const payload = mockSendEmail.mock.calls[0][0]
    expect(payload.to).toBe('alerts@madkrapow.com')
    expect(payload.subject).toBe('[Admin] Print queue needs attention')
    expect(payload.html).toContain('&lt;script&gt;')
    expect(payload.html).not.toContain('<script>')
    expect(payload.html).toContain('https://madkrapow.com/admin/printing')
    expect(payload.text).toContain('• Printer offline <script>')
  })

  it('skips when no admin inbox is configured', async () => {
    mockEnv.ADMIN_EMAIL = undefined
    delete process.env.ADMIN_EMAIL

    const result = await sendPrintHealthAlert(metrics, { healthy: false, alerts: ['x'] })

    expect(result).toBe('skipped')
    expect(mockSendEmail).not.toHaveBeenCalled()
  })
})
