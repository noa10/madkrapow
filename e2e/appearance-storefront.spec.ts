import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

const previewUrl = process.env.APPEARANCE_STOREFRONT_URL;
// The normal E2E suite does not use the isolated preview fixture.
test.skip(!previewUrl, 'Dedicated synthetic appearance preview only');

function localPreviewOrigin(value: string) {
  const target = new URL(value);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') {
    throw Error('Only 127.0.0.1 appearance preview servers may be accessed.');
  }
  return target.origin;
}

test.beforeEach(async ({ context }) => {
  const storefront = localPreviewOrigin(previewUrl!);
  const fixture = process.env.APPEARANCE_STOREFRONT_FIXTURE_URL;
  const allowed = new Set([storefront, ...(fixture ? [localPreviewOrigin(fixture)] : [])]);
  // No browser request may reach a real account, provider, or storefront.
  await context.route('**/*', route =>
    allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
});

const logo = (page: Page) => page.getByRole('link', { name: 'Mad Krapow — home' });
const quickToggle = (page: Page) => page.getByRole('button', { name: /^Switch to (Dark|Light)$/ });
const mobileMenu = (page: Page) => page.getByRole('button', { name: 'Toggle navigation' });
const settingsTrigger = (page: Page) => page.getByRole('button', { name: 'Personal Settings', exact: true });
const settingsDialog = (page: Page) => page.getByRole('dialog', { name: 'Personal Settings', exact: true });
const firstCard = (page: Page) => page.locator('button[aria-label^="View details for "]').first();

async function chooseTheme(page: Page, theme: 'light' | 'dark') {
  const toggle = quickToggle(page);
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAccessibleName(theme === 'light' ? 'Switch to Light' : 'Switch to Dark');
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('html')).toHaveAttribute('data-appearance', theme);
}

async function openSettings(page: Page, mobile: boolean) {
  if (mobile) await mobileMenu(page).click();
  await settingsTrigger(page).click();
  const dialog = settingsDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function top(page: Page) {
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await expect(logo(page)).toBeInViewport();
}

async function capture(page: Page, name: string) {
  const dir = process.env.APPEARANCE_STOREFRONT_ARTIFACT_DIR;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({
    path: join(dir, 'appearance-storefront-' + name + '.png'),
    animations: 'disabled',
    // The dev toolbar is not part of the customer app.
    style: 'nextjs-portal { visibility: hidden !important; }',
  });
}

async function verifyLightActions(page: Page) {
  const hero = page.getByRole('region', { name: 'Hot, Fiery Phad Kra Phao.' });
  const order = hero.getByRole('link', { name: 'Order now' });
  const grab = hero.getByTestId('grab-order-link');
  // Read actual rendered colors rather than the class names. These assertions
  // guard the light-only overrides without changing how the Dark buttons look.
  await expect(order).toHaveCSS('background-image', 'none');
  for (const button of [order, grab]) {
    const ratio = await button.evaluate(element => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      const linearize = (value: number) => value <= 0.04045
        ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      const luminance = (color: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
          channel => linearize(channel / 255),
        );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = getComputedStyle(element);
      const fg = luminance(style.color);
      const bg = luminance(style.backgroundColor);
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 1000, mobile: false },
  { name: 'mobile', width: 390, height: 844, mobile: true },
  { name: 'narrow', width: 320, height: 800, mobile: true },
]) {
  test('real guest storefront: default Light and persistent Dark at ' + viewport.name, async ({ page }) => {
    const { name, width, height, mobile } = viewport;
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page).toHaveTitle(/Mad Krapow/i);
    await expect(page.getByRole('heading', { name: 'Hot, Fiery Phad Kra Phao.' })).toBeVisible();
    await expect(firstCard(page)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('link', { name: 'Explore menu' })).toHaveAttribute('href', '#menu');
    const hasOverflow = () => page.evaluate(() =>
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(await hasOverflow()).toBe(false);
    await verifyLightActions(page);
    if (name !== 'narrow') await capture(page, name + '-light');
    await expect(quickToggle(page)).toBeEnabled();
    const hitArea = await quickToggle(page).boundingBox();
    expect(hitArea?.width).toBeGreaterThanOrEqual(44);
    expect(hitArea?.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);
    const dialog = await openSettings(page, mobile);
    await expect(dialog.getByRole('button', { name: 'System', exact: true })).toBeEnabled();
    if (name === 'mobile') await capture(page, 'mobile-appearance');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(settingsTrigger(page)).toBeFocused();
    if (mobile) await mobileMenu(page).click();
    if (name === 'mobile') {
      await page.getByRole('link', { name: 'Explore menu' }).click();
      await expect(firstCard(page)).toBeInViewport();
      await capture(page, 'mobile-menu-light');
      await top(page);
    }

    await chooseTheme(page, 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await hasOverflow()).toBe(false);
    await top(page);
    if (name !== 'narrow') await capture(page, name + '-dark');

    await page.getByRole('link', { name: 'Explore menu' }).click();
    await expect(firstCard(page)).toBeInViewport();
    if (name === 'mobile') await capture(page, 'mobile-menu-dark');
    await firstCard(page).click();
    const item = page.getByTestId('item-quick-view');
    await expect(item.getByRole('heading', { level: 2 })).toBeVisible();
    await item.getByRole('button', { name: 'Close item view' }).click();
    await expect(item).toBeHidden();
    await top(page);
    await chooseTheme(page, 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
}

test('guest System follows the OS, then either quick action selects an explicit saved mode', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(quickToggle(page)).toBeEnabled();
  let dialog = await openSettings(page, true);
  await dialog.getByRole('button', { name: 'System', exact: true }).click();
  await expect(html).toHaveAttribute('data-appearance', 'system');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(html).toHaveAttribute('data-appearance', 'system');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).toHaveAttribute('data-theme', 'light');
  await chooseTheme(page, 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-appearance', 'dark');
  await expect(html).toHaveAttribute('data-theme', 'dark');

  await page.emulateMedia({ colorScheme: 'dark' });
  dialog = await openSettings(page, true);
  await dialog.getByRole('button', { name: 'System', exact: true }).click();
  await expect(html).toHaveAttribute('data-appearance', 'system');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await chooseTheme(page, 'light');
  await page.reload();
  await expect(html).toHaveAttribute('data-appearance', 'light');
  await expect(html).toHaveAttribute('data-theme', 'light');
});

test('guest Settings remains operable when the mobile menu hides on resize', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(quickToggle(page)).toBeEnabled();
  const dialog = await openSettings(page, true);

  await page.setViewportSize({ width: 1440, height: 1000 });
  // A dialog mounted under the mobile-only navigation can become invisible
  // but still modal after resize, preventing interaction with the whole page.
  await expect(dialog.getByRole('heading', { name: 'Personal Settings' })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(settingsTrigger(page)).toBeFocused();
  await chooseTheme(page, 'light');
});
