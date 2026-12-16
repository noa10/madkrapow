import { expect, test } from '@playwright/test';
import { APPEARANCE_STORAGE_KEY } from '../apps/web/src/lib/appearance/theme';

const quickName = /^Switch to (Light|Dark)$/;

test('an unconfigured visitor sees Light and one quick theme action even on OS Dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 247, 242)');
  await expect(page.getByRole('button', { name: quickName })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Switch to Dark', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toHaveCount(0);
});

test('saved Dark and its sun icon render before the client bundles', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript((key) => localStorage.setItem(key, 'dark'), APPEARANCE_STORAGE_KEY);
  await page.route('**/_next/static/**', (route) =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue()
  );
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'dark');
  const quick = page.getByRole('button', { name: quickName });
  await expect(quick).toBeDisabled();
  await expect(quick.locator('svg.lucide-sun')).toBeVisible();
  await expect(quick.locator('svg.lucide-moon')).toBeHidden();
});

for (const os of ['light', 'dark'] as const) {
  test(`System stays in Personal Settings and the quick action uses resolved ${os} OS mode`, async ({ page }) => {
    const hydrationErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && /hydrat(?:ion|ed|ing)/i.test(message.text())) {
        hydrationErrors.push(message.text());
      }
    });
    await page.emulateMedia({ colorScheme: os });
    await page.goto('/');
    const root = page.locator('html');
    const settings = page.getByRole('button', { name: 'Personal Settings', exact: true });
    await expect(root).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Switch to Dark', exact: true }).click();
    await expect(root).toHaveAttribute('data-appearance', 'dark');
    await expect(root).toHaveAttribute('data-theme', 'dark');

    await settings.click();
    const dialog = page.getByRole('dialog', { name: 'Personal Settings', exact: true });
    const system = dialog.getByRole('button', { name: 'System', exact: true });
    await system.click();
    await expect(system).toHaveAttribute('aria-pressed', 'true');
    await expect(root).toHaveAttribute('data-appearance', 'system');
    await expect(root).toHaveAttribute('data-theme', os);
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe('system');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(settings).toBeFocused();
    await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);

    await page.reload();
    await expect(root).toHaveAttribute('data-appearance', 'system');
    await expect(root).toHaveAttribute('data-theme', os);

    const other = os === 'light' ? 'dark' : 'light';
    for (const colorScheme of [other, os, other]) {
      await page.emulateMedia({ colorScheme });
      await expect(root).toHaveAttribute('data-theme', colorScheme);
    }
    const action = os === 'light' ? 'Switch to Light' : 'Switch to Dark';
    await page.getByRole('button', { name: action, exact: true }).click();
    await expect(root).toHaveAttribute('data-appearance', os);
    await expect(root).toHaveAttribute('data-theme', os);
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe(os);

    await page.emulateMedia({ colorScheme: os });
    await page.emulateMedia({ colorScheme: other });
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await expect(root).toHaveAttribute('data-theme', os);
    await page.reload();
    await expect(root).toHaveAttribute('data-theme', os);
    expect(hydrationErrors).toEqual([]);
  });
}

test('the icon waits for hydration and honors the very first click', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript((key) => localStorage.setItem(key, 'dark'), APPEARANCE_STORAGE_KEY);
  let releaseBundles = () => {};
  const heldBundles = new Promise<void>((resolve) => { releaseBundles = resolve; });
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script') await heldBundles;
    return route.continue();
  });
  const root = page.locator('html');
  try {
    await page.goto('/', { waitUntil: 'commit' });
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: quickName })).toBeDisabled({ timeout: 1500 });
  } finally {
    releaseBundles();
  }
  await page.getByRole('button', { name: 'Switch to Light', exact: true }).click();
  await expect(root).toHaveAttribute('data-appearance', 'light');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe('light');
});
