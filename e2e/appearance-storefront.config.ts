import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const previewUrl = process.env.APPEARANCE_STOREFRONT_URL;
if (!previewUrl) {
  throw Error('Set APPEARANCE_STOREFRONT_URL to the isolated, synthetic storefront server.');
}
const target = new URL(previewUrl);
if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') {
  throw Error('The storefront preview must use 127.0.0.1 over HTTP.');
}

export default defineConfig({
  testDir: '.',
  testMatch: 'appearance-storefront.spec.ts',
  outputDir: join(tmpdir(), 'madk-appearance-storefront-' + process.pid),
  reporter: 'list',
  retries: 0,
  workers: 1,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: target.origin,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  },
});
