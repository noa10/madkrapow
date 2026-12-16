import { expect, test } from '@playwright/test';
import { APPEARANCE_STORAGE_KEY } from '../apps/web/src/lib/appearance/theme';

test('an unconfigured visitor sees Light even when the OS uses Dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 247, 242)');
});

test('a saved Dark choice is restored without the hydration bundles', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript((key) => localStorage.setItem(key, 'dark'), APPEARANCE_STORAGE_KEY);
  await page.route('**/_next/static/**', (route) =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue()
  );
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'dark');
});

test('the Settings picker saves System and only System follows live OS changes', async ({ page }) => {
  const hydrationErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /hydrat(?:ion|ed|ing)/i.test(message.text())) {
      hydrationErrors.push(message.text());
    }
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const root = page.locator('html');
  const picker = page.getByRole('combobox', { name: 'Appearance', exact: true });
  await expect(root).toHaveAttribute('data-theme', 'light');

  await picker.selectOption('system');
  await expect(root).toHaveAttribute('data-appearance', 'system');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe('system');

  await page.reload();
  await expect(picker).toHaveValue('system');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  // Multiple changes distinguish the media listener from one-time hydration.
  for (const colorScheme of ['light', 'dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(root).toHaveAttribute('data-theme', colorScheme);
  }

  await picker.selectOption('dark');
  await expect(root).toHaveAttribute('data-appearance', 'dark');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(hydrationErrors).toEqual([]);
});

test('the picker gates the first input until hydration without changing prepaint', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript((key) => localStorage.setItem(key, 'dark'), APPEARANCE_STORAGE_KEY);
  let releaseBundles = () => {};
  const heldBundles = new Promise<void>((resolve) => { releaseBundles = resolve; });
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script') await heldBundles;
    return route.continue();
  });
  const root = page.locator('html');
  const picker = page.getByRole('combobox', { name: 'Appearance', exact: true });
  try {
    await page.goto('/', { waitUntil: 'commit' });
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await expect(picker).toBeDisabled({ timeout: 1500 });
  } finally {
    releaseBundles();
  }
  // Selecting immediately after release must wait for a genuinely interactive picker.
  await picker.selectOption('system');
  await expect(root).toHaveAttribute('data-appearance', 'system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe('system');
});
