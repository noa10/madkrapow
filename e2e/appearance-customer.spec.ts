import { expect, test, type BrowserContext } from '@playwright/test';

const preview = process.env.APPEARANCE_CUSTOMER_URL;
test.skip(!preview, 'Isolated loopback-only customer appearance acceptance');

const allowedOrigins = new Set(['http://127.0.0.1:4880', 'http://127.0.0.1:4881']);

test.beforeEach(async ({ context }) => {
  if (new URL(preview!).origin !== 'http://127.0.0.1:4880') throw Error('Loopback fixture required');
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (!allowedOrigins.has(url.origin)) return route.abort();
    // All non-read requests must be explicitly fulfilled by a case-local mock.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.abort();
    return route.continue();
  });
});

const id = (value: number) => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function useSyntheticCustomer(context: BrowserContext, verified = true) {
  // Never use a real provider credential. The loopback stub recognizes this
  // deliberately non-provider token; the app still takes its ordinary guard.
  const user = {
    id: id(80), aud: 'authenticated', role: 'authenticated',
    email: 'appearance-preview@example.invalid',
    email_confirmed_at: verified ? '2026-12-16T00:00:00.000Z' : null,
    app_metadata: {}, user_metadata: {}, created_at: '2026-12-16T00:00:00.000Z',
  };
  const expires_at = Math.floor(Date.now() / 1000) + 1800;
  const access_token = [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: user.id, exp: expires_at, role: user.role, aud: user.aud }),
    verified ? 'appearancefixture' : 'appearanceunverifiedfixture',
  ].join('.');
  await context.addCookies([{
    name: 'sb-127-auth-token',
    value: 'base64-' + encode({
      access_token, expires_at, user, expires_in: 1800, token_type: 'bearer',
      refresh_token: 'synthetic-fixture-only',
    }),
    url: 'http://127.0.0.1:4880',
  }]);
  return user;
}

const mockOrder = {
  id: id(100), order_number: 'MK-PREVIEW', display_code: 'MK-PREVIEW',
  status: 'preparing', subtotal_cents: 1590, total_cents: 1590, delivery_fee_cents: 0,
  delivery_type: 'self_pickup', delivery_address_json: null, source: 'web',
  created_at: '2026-12-16T00:00:00.000Z', order_items: [],
};

for (const theme of ['light', 'dark'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(value => {
        localStorage.setItem('madkrapow:appearance', value);
      }, theme);
      await page.setViewportSize({ width: 390, height: 844 });
    });

    test('guest routes: menu, item options, empty cart and checkout guard', async ({ page }) => {
      await page.goto('/cart');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByText('Your cart is empty')).toBeVisible();
      await page.goto('/checkout');
      await expect(page).toHaveURL(/auth\/signup\?redirect=%2Fcheckout/);
      const signUp = page.getByRole('heading', { name: 'Create your account', level: 2 });
      await expect(signUp).toBeVisible();
      await expect(signUp).toHaveCSS('color', theme === 'light'
        ? 'rgb(37, 27, 24)' : 'rgb(255, 255, 255)');
      await page.goto('/item/chicken-pad-kra-pao');
      await expect(page.getByRole('heading', { name: 'Chicken Pad Kra Pao' })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.goto('/about');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    });

    test('auth, tracked-order and QR not-found surfaces render without a real session', async ({ page }) => {
      await page.goto('/auth');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.route('http://127.0.0.1:4881/auth/v1/recover**', route => route.fulfill({
        json: {}, headers: { 'access-control-allow-origin': 'http://127.0.0.1:4880' },
      }));
      await page.goto('/auth/reset-password');
      await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
      await page.getByLabel('Email address').fill('appearance-preview@example.invalid');
      await page.getByRole('button', { name: 'Send reset link' }).click();
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
      await page.goto('/auth/update-password');
      await expect(page.getByRole('heading', { name: 'Link Expired' })).toBeVisible();
      await page.goto('/orders');
      await expect(page).toHaveURL(/auth\?redirect=%2Forders/);
      await page.goto('/t/short-fixture-token');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.goto('/order/' + id(100));
      await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
    });

    test('QR guest order and printable receipt share the theme boundary', async ({ page }) => {
      await page.goto('/t/demo-appearance-table-token');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Preview Table 7');
      await expect(page.getByText('Chicken Pad Kra Pao').first()).toBeVisible();
      await page.goto('/t/demo-appearance-table-token/receipt/' + id(100));
      await expect(page.getByRole('heading', { name: 'Receipt' })).toBeVisible();
      await expect(page.getByText('PAID', { exact: true })).toBeVisible();
      await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    });

    test('synthetic account: Appearance, order list/error and payment return status', async ({ context, page }) => {
      const customer = await useSyntheticCustomer(context);
      let orders = { success: true, orders: [] as typeof mockOrder[], error: '' };
      await page.route('http://127.0.0.1:4880/api/customer/profile', route => route.fulfill({
        json: { success: true, customer: { ...customer, name: 'Appearance Preview' }, addresses: [], contacts: [] },
      }));
      await page.route('http://127.0.0.1:4880/api/orders', route => route.fulfill({ json: orders }));
      await page.goto('/profile');
      await expect(page.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);
      const profileSettings = page.getByRole('main').getByRole('button', { name: 'Personal Settings', exact: true });
      await profileSettings.click();
      const settings = page.getByRole('dialog', { name: 'Personal Settings', exact: true });
      await expect(settings.getByRole('button', { name: 'System', exact: true })).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(settings).toBeHidden();
      await expect(profileSettings).toBeFocused();
      await page.goto('/orders');
      await expect(page.getByText('No orders found')).toBeVisible();
      orders = { ...orders, orders: [mockOrder] };
      await page.reload();
      await expect(page.getByText(/MK-PREVIEW/).first()).toBeVisible();
      orders = { success: false, orders: [], error: 'Synthetic orders temporarily unavailable' };
      await page.reload();
      await expect(page.getByText(orders.error)).toBeVisible();
      await page.goto('/order/' + id(100));
      await expect(page.getByRole('heading', { name: 'Order Status', exact: true })).toBeVisible();
      await page.goto('/order/' + id(999));
      await expect(page.getByRole('heading', { name: 'Order not found' })).toBeVisible();
      await page.goto('/order/success?orderId=' + id(100));
      await expect(page.getByRole('heading', { name: 'Payment Confirmed!' })).toBeVisible();
      await page.goto('/order/success?orderId=' + id(101));
      await expect(page.getByRole('heading', { name: 'Order Cancelled' })).toBeVisible();
    });

    test('synthetic checkout loading and unverified-email guard', async ({ context, page }) => {
      await useSyntheticCustomer(context, false);
      let revealMenu = () => {};
      const menuReady = new Promise<void>(resolve => { revealMenu = resolve; });
      await page.route(/^http:\/\/127\.0\.0\.1:4881\/rest\/v1\/menu_items(?:\?|$)/, async route => {
        await menuReady;
        await route.continue();
      });
      try {
        await page.goto('/checkout', { waitUntil: 'domcontentloaded' });
        await expect(page.getByRole('heading', { name: 'Checkout' })).toBeVisible();
        await expect(page.locator('main .animate-pulse').first()).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      } finally {
        revealMenu();
      }
      await expect(page.getByRole('heading', { name: 'Verify your email to continue' })).toBeVisible();
      await expect(page.getByRole('button', { name: /Pay RM/ })).toHaveCount(0);
    });

    test('synthetic checkout: empty, invalid address, timing and payment selection, no submission', async ({ context, page }) => {
      const customer = await useSyntheticCustomer(context);
      // Late-night wall clock on the test host must not remove today's slots.
      await page.clock.setFixedTime(new Date('2026-12-16T03:30:00.000Z'));
      await page.route('http://127.0.0.1:4880/api/promos/*', route => route.fulfill({
        json: { success: true, applied: [] },
      }));
      let methods = [
        { id: 'stripe', label: 'Card', description: 'Synthetic method' },
        { id: 'billplz', label: 'FPX', description: 'Synthetic method' },
      ];
      await page.route('http://127.0.0.1:4880/api/checkout/bootstrap', route => route.fulfill({
        json: { success: true, addresses: [], contacts: [], applied: [], methods },
      }));
      await page.goto('/checkout');
      await expect(page.getByText('Your cart is empty. Add some items first.')).toBeVisible();
      await page.evaluate(menuItemId => localStorage.setItem('cart-storage', JSON.stringify({
        state: { items: [{ menu_item_id: menuItemId, quantity: 1, selected_modifiers: [],
          special_instructions: '', unit_price: 1590 }], appliedPromos: [], includeCutlery: true },
        version: 0,
      })), id(2));
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Order Summary' })).toBeVisible();
      await page.getByRole('button', { name: 'Delivery', exact: true }).click();
      await page.getByRole('button', { name: 'Add Delivery Address' }).click();
      await page.getByRole('button', { name: 'Confirm Address' }).click();
      await expect(page.getByPlaceholder('John Doe')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('#full_name-error')).toBeVisible();
      await page.getByRole('button', { name: 'Pickup', exact: true }).click();
      const schedule = page.getByRole('button', { name: 'Schedule', exact: true });
      await schedule.click();
      await expect(schedule).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'Select a time slot' })).toBeDisabled();
      const slot = page.getByRole('button', { name: /^\d{1,2}:\d{2}/ }).first();
      await slot.click();
      await expect(slot).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText(/^Selected:/)).toBeVisible();
      const fpx = page.getByRole('radio', { name: /FPX/ });
      await page.getByText('FPX', { exact: true }).click();
      await expect(fpx).toBeChecked();
      await expect(page.getByText(/redirected to Billplz/)).toBeVisible();
      const pay = page.getByRole('button', { name: /Pay RM/ });
      await expect(pay).toBeEnabled();
      const draftItems = () => page.evaluate(() =>
        JSON.parse(localStorage.getItem('cart-storage') || '{}').state?.items,
      );
      const before = await draftItems();
      const chosenSlot = await slot.textContent();
      const nextTheme = theme === 'light' ? 'dark' : 'light';
      const settings = await context.newPage();
      try {
        await settings.route('http://127.0.0.1:4880/api/customer/profile', route => route.fulfill({
          json: { success: true, customer, addresses: [], contacts: [] },
        }));
        await settings.route('http://127.0.0.1:4880/api/orders', route => route.fulfill({
          json: { success: true, orders: [] },
        }));
        const expectDraftKept = async () => {
          expect(await draftItems()).toEqual(before);
          await expect(fpx).toBeChecked();
          await expect(slot).toHaveAttribute('aria-pressed', 'true');
          await expect(slot).toHaveText(chosenSlot!);
          await expect(pay).toBeEnabled();
        };
        await page.emulateMedia({ colorScheme: nextTheme });
        await settings.emulateMedia({ colorScheme: nextTheme });
        await settings.goto('/profile');
        await settings.getByRole('main').getByRole('button', { name: 'Personal Settings', exact: true }).click();
        const dialog = settings.getByRole('dialog', { name: 'Personal Settings', exact: true });
        await dialog.getByRole('button', { name: 'System', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-appearance', 'system');
        await expect(page.locator('html')).toHaveAttribute('data-theme', nextTheme);
        await expectDraftKept();

        await settings.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        const action = theme === 'light' ? 'Switch to Light' : 'Switch to Dark';
        await settings.getByRole('button', { name: action, exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-appearance', theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expectDraftKept();
      } finally {
        await settings.close();
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(fpx).toBeChecked();
      await expect(schedule).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      methods = [];
      await page.reload();
      await expect(page.getByText(/No payment methods are available/)).toBeVisible();
      await expect(page.getByRole('button', { name: /Pay RM/ })).toBeDisabled();
    });
  });
}
