import { defineConfig, devices } from '@playwright/test'

// Uses only a private loopback fixture. Never launches the normal dev app.
export default defineConfig({
  testDir: '.',
  testMatch: 'appearance-staff.spec.ts',
  workers: 1,
  reporter: 'list',
  timeout: 65_000,
  use: {
    ...devices['Desktop Chrome'],
    colorScheme: 'dark',
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 1050 },
  },
})
