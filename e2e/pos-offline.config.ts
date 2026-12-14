import { defineConfig, devices } from '@playwright/test'

// This fixture owns an isolated local server and never starts the regular
// dev app, whose configuration could point at a live backend.
export default defineConfig({
  testDir: '.',
  testMatch: 'pos-offline.spec.ts',
  workers: 1,
  reporter: 'list',
  timeout: 65_000,
  use: { ...devices['Desktop Chrome'] },
})
