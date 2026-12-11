import { test, expect, type Page } from '@playwright/test';

const quickView = (page: Page) => page.getByTestId('item-quick-view');
const firstCard = (page: Page) =>
  page.locator('button[aria-label^="View details for "]').first();

async function openMenu(page: Page) {
  await page.goto('/');
  await expect(page).toHaveTitle(/Mad Krapow/i);
  await expect(firstCard(page)).toBeVisible({ timeout: 15000 });
}

async function openQuickView(page: Page) {
  await openMenu(page);
  await firstCard(page).click();
  await expect(quickView(page)).toBeVisible();
  return quickView(page);
}

test.describe('Menu browsing', () => {
  test('shows the menu catalogue on the home page', async ({ page }) => {
    await openMenu(page);
    const cards = page.locator('button[aria-label^="View details for "]');
    expect(await cards.count()).toBeGreaterThan(0);
  });

  test('opens and closes the item quick view', async ({ page }) => {
    const dialog = await openQuickView(page);
    await expect(dialog.getByRole('heading', { level: 2 })).toBeVisible();

    await dialog.getByRole('button', { name: 'Close item view' }).click();
    await expect(dialog).toBeHidden();
  });

  test('opens the item image zoom modal from the quick view', async ({ page }) => {
    const dialog = await openQuickView(page);
    await dialog.getByTestId('item-image-preview-button').click();

    const modal = page.getByTestId('item-image-modal');
    const zoomToggle = page.getByTestId('item-image-zoom-toggle');
    await expect(modal).toBeVisible();
    await expect(zoomToggle).toHaveText('Zoom in');

    await zoomToggle.click();
    await expect(zoomToggle).toHaveText('Zoom out');
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });

  test('filters the catalogue by category', async ({ page }) => {
    await openMenu(page);
    const tabs = page.locator('nav[aria-label="Menu categories"] button:visible');
    expect(await tabs.count()).toBeGreaterThan(1);

    await tabs.nth(1).click();
    await expect(page).toHaveURL(/\?category=/);
  });

  test('keeps search reachable when nothing matches', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openMenu(page);

    const search = page.locator('input[aria-label="Search the menu"]:visible').first();
    await search.fill('zzzz-no-such-dish');

    await expect(page.getByText('No items match', { exact: false })).toBeVisible();
    await expect(search).toBeInViewport();

    await page.locator('button:has-text("Clear search")').last().click();
    await expect(firstCard(page)).toBeVisible();
  });

  test('keeps the search box pinned while scrolling the menu on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openMenu(page);

    const search = page.locator('input[aria-label="Search the menu"]:visible').first();
    await expect(search).toBeInViewport();

    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(500);

    await expect(search).toBeInViewport();
  });
});
