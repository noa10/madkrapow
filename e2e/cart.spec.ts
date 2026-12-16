import { test, expect } from '@playwright/test';

test.describe('Shopping Cart', () => {
  test('should add item to cart from menu', async ({ page }) => {
    await page.goto('/');
    // The real Appearance picker is disabled on the server and enabled only
    // after the client shell hydrates. A visible SSR item alone is not ready.
    await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toBeEnabled();

    const simpleItem = page
      .locator('article')
      .filter({ hasNotText: 'Customizable' })
      .getByRole('button', { name: /^View details for / })
      .first();

    if ((await simpleItem.count()) === 0) {
      test.skip(true, 'No menu item without customization is available');
    }

    await simpleItem.click();
    const dialog = page.getByTestId('item-quick-view');
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: /^Add item/ }).click();
    await expect(dialog).toBeHidden();
  });

  test('should view cart page', async ({ page }) => {
    await page.goto('/cart');
    
    await expect(page.locator('h1')).toContainText(/cart/i, { timeout: 10000 });
  });

  test('should update item quantity in cart', async ({ page }) => {
    await page.goto('/cart');
    
    const increaseButton = page.locator('button[aria-label*="increase"], button:has-text("+")').first();
    const decreaseButton = page.locator('button[aria-label*="decrease"], button:has-text("-")').first();
    
    if (await increaseButton.isVisible()) {
      await increaseButton.click();
      await page.waitForTimeout(500);
    }
  });

  test('should remove item from cart', async ({ page }) => {
    await page.goto('/cart');
    
    const removeButton = page.locator('button:has-text("Remove"), button[aria-label*="Remove"]').first();
    
    if (await removeButton.isVisible()) {
      await removeButton.click();
      await page.waitForTimeout(500);
    }
  });
});
