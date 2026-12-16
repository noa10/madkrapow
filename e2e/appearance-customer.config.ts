import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const preview = process.env.APPEARANCE_CUSTOMER_URL;
if (!preview || new URL(preview).origin !== 'http://127.0.0.1:4880') {
  throw Error('Use the isolated synthetic customer server on 127.0.0.1:4880.');
}

export default defineConfig({
  testDir: '.',
  testMatch: ['appearance-customer.spec.ts', 'cart.spec.ts', 'menu.spec.ts'],
  outputDir: join(tmpdir(), 'madk-appearance-customer-' + process.pid),
  reporter: 'list',
  retries: 0,
  workers: 1,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: preview,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  },
});
