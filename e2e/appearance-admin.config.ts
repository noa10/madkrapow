import { defineConfig, devices } from '@playwright/test'

// Loopback only: no Next dev server, production environment or provider account.
export default defineConfig({
  testDir: '.',
  testMatch: 'appearance-admin.spec.ts',
  workers: 1,
  reporter: 'list',
  timeout: 100_000,
  use: {
    ...devices['Desktop Chrome'],
    colorScheme: 'dark',
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 1000 },
  },
})
