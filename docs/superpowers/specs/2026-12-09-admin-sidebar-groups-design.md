# Admin sidebar groups + merchant settings description — design

**Date:** 2026-12-09
**Status:** Approved

## Intent

With 12 items, the web admin sidebar is a flat, unscannable list. Group the
items under five labeled sections. Separately, the merchant app's Settings
entry in the "More" tab still advertises HubboPOS integration, which has
been hidden/removed from the UI; replace it with the truth.

## 1. Web admin sidebar categories

Items move into groups in `apps/web/src/app/admin/layout.tsx` (nav data) and
are rendered grouped by `apps/web/src/components/layout/AdminSidebar.tsx`:

```
OVERVIEW    Dashboard
OPERATIONS  Orders, POS, Tables, Kitchen, Printing
CATALOG     Menu, Promos
INSIGHTS    Analytics, Reports
ADMIN       Employees, Settings
```

Constraints:

- Role filtering still happens per item; groups with no visible items are
  omitted entirely (kitchen role sees Overview + Operations only).
- Collapsed desktop sidebar (72px): group labels are hidden, groups are
  separated by a hairline divider; tooltips keep working.
- Mobile drawer (`ResponsiveSidebar`) shows the same groups with labels.
- `AdminBottomNav` (mobile) stays flat — it scrolls horizontally; headings
  don't fit.
- Active-item logic and the localStorage-backed `sidebar:admin` collapse
  persistence are untouched.
- Pure data/rendering change: no routes, auth, or roles change.

## 2. Merchant settings description

`apps/merchant/lib/features/promos/presentation/screens/placeholder_more_screen.dart:124`
reads `'HubboPOS integration and store config'`. The Settings screen holds
App Updates, Notice Bar, Working Hours and Receipt Printer. Replace with:

> `'Store hours, notice bar and printer settings'`

No other user-facing HubboPOS strings exist in the merchant app (remaining
mentions are internal providers/repository names for hidden features).

## Approaches considered

- **Five labeled groups** (chosen) — best scanability at 12 items; explicit
  section semantics.
- Three broad groups — fewer headings but long sub-lists (6+ items each).
- Unlabeled dividers — lightest change, but users must infer the clusters.

## Non-goals

- No new nav items, no reordering of pages, no changes to mobile bottom nav.
- No removal of the hidden HubboPOS backend/providers.

## Verification

- `npm run typecheck && npm run lint` in apps/web.
- Render test via `react-dom/server` asserting group labels and role
  filtering (per repo's no-DOM test pattern).
- `flutter analyze` + existing widget tests in apps/merchant.
