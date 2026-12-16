# Appearance

Mad Krapow starts in Light even on a device set to Dark. Light uses the warm
canvas `#FAF7F2`, white cards, charcoal text, and chili accents. Dark retains the
original Fiery Wok colors and styling. Product and provider artwork, receipt
output and photo scrims are not recolored as normal app surfaces.

Appearance offers **Light**, **Dark**, and **System**. Only System follows live
changes to the OS appearance. The choice is local to the browser profile and
site, or the installed Flutter app. It is not an account preference. Changing
it should not restart navigation, clear drafts, or change operation permissions.

### Where to change it

- Storefront guests: desktop header or mobile menu. Signed-in customers:
  Profile → Appearance.
- Admin/Kitchen: Appearance in the sidebar or mobile More. Counter POS:
  Appearance in the register header. Access to staff features is unchanged.
- Flutter Customer: Settings → Appearance. Flutter Merchant: More →
  Appearance.

### Adding another screen

Use semantic surface, text, border, focus and status roles instead of hardcoded
Dark colors. Web uses the `data-theme` selector and application color tokens;
use `dark:` for an existing Dark-only presentation when a common role would
change it. Flutter uses `Theme.of(context)`, `AppColors.of(context)`,
`BrandColors.of(context)` and `AppStatusColors.of(context)` for theme-dependent
values. Use fixed values intentionally for artwork, print and shared branding.

The Web preference script runs before the first page body paint and is also in
the cached POS shell. Both Flutter apps read the stored choice before installing
their app tree. The OS-owned native launch screen is not controlled by this
preference; the chosen theme applies to the first Flutter frame.

### Verification

Verify default Light under a dark OS, stored Dark after restart, System changing
live, and explicit Light/Dark ignoring OS changes. Check representative desktop,
narrow mobile, tablet and wide POS layouts, plus empty, loading, error,
validation, disabled, focus, dialog and status states. Try a theme change with an
active cart, checkout draft or POS draft and confirm the state is intact.

Use local synthetic storefront, staff and POS fixtures and Flutter widget
tests for appearance flows. Local appearance tests must not use provider
payments, physical printers or production data.

For the synthetic customer browser suite, run
`python3 e2e/fixtures/appearance-customer.py`. Start Next in a disposable
workspace with no real `.env` files, pointing Supabase at `http://127.0.0.1:4881`
with fixture-only keys and binding the app to `http://127.0.0.1:4880`. Run
`APPEARANCE_CUSTOMER_URL=http://127.0.0.1:4880 npx playwright test -c e2e/appearance-customer.config.ts`.
The staff and offline POS specs start their own loopback fixtures.

Known Dark contrast exceptions remain unchanged: Web Kitchen Paid and Preparing
(2.71:1 and 2.89:1), the Flutter Customer Grab review badge (2.84:1), and the
Flutter Merchant selected navigation text and error snackbar (about 4.21:1 and
3.42:1). The Web password recovery screens also retain their legacy white form
and some low-contrast Dark text. A separate Dark accessibility change could
address these.
