import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('GrabFood environment normalization', () => {
  it('parses flags and token expiry when general validation is skipped', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    vi.stubEnv('GRABFOOD_ENV', 'staging')
    vi.stubEnv('GRABFOOD_ENABLED', 'true')
    vi.stubEnv('GRABFOOD_WEBHOOK_HMAC_REQUIRED', 'false')
    vi.stubEnv('GRABFOOD_PARTNER_TOKEN_TTL_SECONDS', '3600')
    const { env } = await import('./env')
    expect(env.GRABFOOD_ENABLED).toBe(true)
    expect(env.GRABFOOD_WEBHOOK_HMAC_REQUIRED).toBe(false)
    expect(env.GRABFOOD_PARTNER_TOKEN_TTL_SECONDS).toBe(3600)
  })

  it('defaults to disabled without enabling HMAC when validation is skipped', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    for (const key of ['GRABFOOD_ENABLED', 'GRABFOOD_ENV', 'GRABFOOD_WEBHOOK_HMAC_REQUIRED', 'GRABFOOD_PARTNER_TOKEN_TTL_SECONDS']) {
      vi.stubEnv(key, undefined)
    }
    const { env } = await import('./env')
    expect(env.GRABFOOD_ENABLED).toBe(false)
    expect(env.GRABFOOD_ENV).toBe('mock')
    expect(env.GRABFOOD_WEBHOOK_HMAC_REQUIRED).toBe(false)
    expect(env.GRABFOOD_PARTNER_TOKEN_TTL_SECONDS).toBe(604800)
  })

  it('normalizes GrabFood settings despite an unrelated validation failure', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'false')
    vi.stubEnv('BILLPLZ_ENV', 'not-an-environment')
    vi.stubEnv('GRABFOOD_ENABLED', 'true')
    vi.stubEnv('GRABFOOD_ENV', 'staging')
    vi.stubEnv('GRABFOOD_WEBHOOK_HMAC_REQUIRED', 'false')
    vi.stubEnv('STRIPE_SECRET_KEY', undefined)
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', undefined)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { env } = await import('./env')
      expect(env.GRABFOOD_ENABLED).toBe(true)
      expect(env.GRABFOOD_WEBHOOK_HMAC_REQUIRED).toBe(false)
    } finally {
      log.mockRestore()
    }
  })
})

describe('Print queue environment normalization', () => {
  it('parses PRINT_JOBS_V2 when general validation is skipped', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    vi.stubEnv('PRINT_JOBS_V2', 'true')
    const { env } = await import('./env')

    expect(env.PRINT_JOBS_V2).toBe(true)
  })

  it('defaults PRINT_JOBS_V2 to false (auto-print paused)', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    vi.stubEnv('PRINT_JOBS_V2', undefined)
    const { env } = await import('./env')

    expect(env.PRINT_JOBS_V2).toBe(false)
  })
})

describe('Payment environment normalization', () => {
  it('parses disabled payment flags when general validation is skipped', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    vi.stubEnv('STRIPE_ENABLED', 'false')
    vi.stubEnv('BILLPLZ_ENABLED', 'false')
    const { env } = await import('./env')

    expect(env.STRIPE_ENABLED).toBe(false)
    expect(env.BILLPLZ_ENABLED).toBe(false)
  })

  it('defaults both payment methods to enabled', async () => {
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true')
    vi.stubEnv('STRIPE_ENABLED', undefined)
    vi.stubEnv('BILLPLZ_ENABLED', undefined)
    const { env } = await import('./env')

    expect(env.STRIPE_ENABLED).toBe(true)
    expect(env.BILLPLZ_ENABLED).toBe(true)
  })
})

describe('Telegram-disabled environment compatibility', () => {
  it('keeps ordinary config defaults with noncanonical unused Telegram values', async () => {
    const fixtures = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://db.fixture.invalid',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-anon',
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
      NEXT_PUBLIC_GOOGLE_MAPS_KEY: 'AIzaFixture',
      NEXT_PUBLIC_URL: 'https://store.fixture.invalid',
      TELEGRAM_BOT_TOKEN: 'bot-legacy-fixture',
      TELEGRAM_WEBHOOK_SECRET: 'legacy fixture + secret',
    }
    for (const [key, val] of Object.entries(fixtures)) vi.stubEnv(key, val)
    for (const key of ['SKIP_ENV_VALIDATION', 'BILLPLZ_ENV', 'TELEGRAM_PICKUP_MODE', 'TELEGRAM_PICKUP_ENABLE_HOSTED']) {
      vi.stubEnv(key, undefined)
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { env } = await import('./env')
      const { hostedTelegramProfile } = await import('@/lib/bots/telegram-profile')
      const { getTelegramWebhookSecret } = await import('@/lib/bots/telegram')
      expect(err).not.toHaveBeenCalled()
      expect(env.BILLPLZ_ENV).toBe('sandbox')
      expect(env.STRIPE_ENABLED).toBe(true)
      expect(hostedTelegramProfile(process.env)).toBeNull()
      expect(getTelegramWebhookSecret()).toBeNull()
    } finally {
      err.mockRestore()
    }
  })
})
