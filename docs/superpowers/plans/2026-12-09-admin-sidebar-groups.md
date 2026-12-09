# Admin Sidebar Groups + Merchant Settings Copy — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Group the 12 web admin sidebar links under five labeled sections, and replace the merchant app's stale "HubboPOS integration" Settings subtitle with accurate copy.

**Architecture:** A pure grouping helper in `apps/web/src/lib/admin/nav-groups.ts` assigns nav items to ordered group definitions by `key` (role filtering stays in `apps/web/src/app/admin/layout.tsx`, which is untouched). `AdminSidebar` renders the returned groups; `AdminBottomNav` stays flat. The merchant change is a one-line copy fix plus a widget test.

**Tech Stack:** Next.js 16 client components, React 19, lucide-react, Vitest (node env, `react-dom/server` for component tests — no DOM), Flutter/Riverpod + mocktail.

**Spec:** `docs/superpowers/specs/2026-12-09-admin-sidebar-groups-design.md`

## Global Constraints

- Group labels, in order: `Overview`, `Operations`, `Catalog`, `Insights`, `Admin`. Items: Overview=[dashboard]; Operations=[orders, pos, tables, kitchen, printing]; Catalog=[menu, promos]; Insights=[analytics, reports]; Admin=[employees, settings].
- Groups with no visible items are omitted entirely (role filtering already happened upstream).
- Collapsed desktop sidebar (72px): group labels hidden, hairline divider between groups. Mobile drawer keeps labels. `AdminBottomNav` unchanged.
- Active-item detection, `sidebar:admin` localStorage persistence, routes, roles: unchanged.
- Merchant subtitle becomes exactly: `'Store hours, notice bar and printer settings'`.
- Web tests: vitest collects only `apps/web/src/**/*.test.ts` in a node environment. Render components with `renderToStaticMarkup(React.createElement(...))` — no JSX in `.test.ts`, no DOM.
- Do not change any Next.js routing/API usage; `apps/web/AGENTS.md` docs need no re-read for pure JSX/data edits.
- Commit style: conventional commits; each commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. **A nav item is added to `allNavItems` but not to any group definition** — it must still appear in the sidebar (trailing "More" fallback group), never silently vanish.
2. **A role sees only a subset of items** (kitchen sees Dashboard + Kitchen; cashier sees Dashboard, Orders, POS) — no empty group headings.
3. **Collapsed desktop sidebar** — labels must be hidden at `lg` but the mobile drawer must still show them; no layout overflow.
4. **Nested routes** (`/admin/analytics/reports`) — exactly one item is active, the longest href match, unaffected by grouping.
5. **Merchant non-admin** — must not see the Settings tile; admin must see the new subtitle, not the old one.

---

### Task 1: Grouping helper (pure)

**Files:**
- Create: `apps/web/src/lib/admin/nav-groups.ts`
- Test: `apps/web/src/lib/admin/__tests__/nav-groups.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface NavGroup<T extends { key: string }> { key: string; label: string; items: T[] }`
  - `const ADMIN_NAV_GROUP_DEFS: ReadonlyArray<{ key: string; label: string; itemKeys: readonly string[] }>`
  - `function groupNavItems<T extends { key: string }>(items: T[]): NavGroup<T>[]`

- [ ] **Step 1: Write the failing test**

```ts
// apps/web/src/lib/admin/__tests__/nav-groups.test.ts
import { describe, expect, it } from "vitest"

import { ADMIN_NAV_GROUP_DEFS, groupNavItems } from "../nav-groups"

const item = (key: string) => ({ key, href: `/${key}`, label: key })

const ALL_KEYS = [
  "dashboard", "orders", "pos", "tables", "kitchen", "printing",
  "menu", "employees", "analytics", "reports", "promos", "settings",
]

describe("groupNavItems", () => {
  it("defines the five approved groups in order", () => {
    expect(ADMIN_NAV_GROUP_DEFS.map((g) => g.label)).toEqual([
      "Overview", "Operations", "Catalog", "Insights", "Admin",
    ])
    expect(ADMIN_NAV_GROUP_DEFS[1].itemKeys).toEqual(
      ["orders", "pos", "tables", "kitchen", "printing"],
    )
  })

  it("assigns all 12 items under the admin role set", () => {
    const groups = groupNavItems(ALL_KEYS.map(item))
    expect(groups.map((g) => g.key)).toEqual(
      ["overview", "operations", "catalog", "insights", "admin"],
    )
    expect(groups.map((g) => g.items.map((i) => i.key))).toEqual([
      ["dashboard"],
      ["orders", "pos", "tables", "kitchen", "printing"],
      ["menu", "promos"],
      ["analytics", "reports"],
      ["employees", "settings"],
    ])
  })

  it("omits groups that have no items after role filtering", () => {
    // kitchen role: dashboard + kitchen only
    const groups = groupNavItems([item("dashboard"), item("kitchen")])
    expect(groups.map((g) => g.label)).toEqual(["Overview", "Operations"])
    expect(groups[1].items.map((i) => i.key)).toEqual(["kitchen"])
  })

  it("keeps unassigned items visible in a trailing More group", () => {
    const groups = groupNavItems([item("dashboard"), item("brand-new-page")])
    expect(groups.map((g) => g.label)).toEqual(["Overview", "More"])
    expect(groups[1].items.map((i) => i.key)).toEqual(["brand-new-page"])
  })

  it("preserves input order within a group", () => {
    const groups = groupNavItems([item("promos"), item("menu")])
    expect(groups[0].items.map((i) => i.key)).toEqual(["promos", "menu"])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/web/src/lib/admin/__tests__/nav-groups.test.ts` (from repo root)
Expected: FAIL — cannot resolve `../nav-groups`.

- [ ] **Step 3: Implement `apps/web/src/lib/admin/nav-groups.ts`**

```ts
export interface NavGroupDefinition {
  key: string
  label: string
  itemKeys: readonly string[]
}

export const ADMIN_NAV_GROUP_DEFS: ReadonlyArray<NavGroupDefinition> = [
  { key: "overview", label: "Overview", itemKeys: ["dashboard"] },
  { key: "operations", label: "Operations", itemKeys: ["orders", "pos", "tables", "kitchen", "printing"] },
  { key: "catalog", label: "Catalog", itemKeys: ["menu", "promos"] },
  { key: "insights", label: "Insights", itemKeys: ["analytics", "reports"] },
  { key: "admin", label: "Admin", itemKeys: ["employees", "settings"] },
]

export interface NavGroup<T extends { key: string }> {
  key: string
  label: string
  items: T[]
}

/**
 * Assign already-role-filtered nav items to the ordered group definitions.
 * Items keep their incoming order inside a group; empty groups are dropped.
 * Any item whose key is not in a definition lands in a trailing "More" group
 * so a newly added nav item can never disappear from the sidebar.
 */
export function groupNavItems<T extends { key: string }>(items: T[]): NavGroup<T>[] {
  const assigned = new Set(ADMIN_NAV_GROUP_DEFS.flatMap((def) => def.itemKeys))
  const groups: NavGroup<T>[] = ADMIN_NAV_GROUP_DEFS.map((def) => ({
    key: def.key,
    label: def.label,
    items: items.filter((item) => def.itemKeys.includes(item.key)),
  })).filter((group) => group.items.length > 0)

  const unassigned = items.filter((item) => !assigned.has(item.key))
  if (unassigned.length > 0) {
    groups.push({ key: "more", label: "More", items: unassigned })
  }
  return groups
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/web/src/lib/admin/__tests__/nav-groups.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/admin/nav-groups.ts apps/web/src/lib/admin/__tests__/nav-groups.test.ts
git commit -m "feat(admin): add ordered nav grouping helper for the sidebar

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: Render groups in AdminSidebar

**Files:**
- Modify: `apps/web/src/components/layout/AdminSidebar.tsx:50-82` (the `<nav>` block)
- Test: `apps/web/src/components/layout/__tests__/AdminSidebar.test.ts`

**Interfaces:**
- Consumes: `groupNavItems` from `@/lib/admin/nav-groups` (Task 1), called with the existing `navItems` prop.
- Produces: `AdminSidebar` keeps its existing props (`mobileOpen`, `onMobileClose`, `navItems`, `collapsed?`, `onToggleCollapsed?`) and local `NavItem` interface; no prop changes, so `apps/web/src/app/admin/layout.tsx` and `AdminBottomNav` are untouched.

- [ ] **Step 1: Write the failing render test**

```ts
// apps/web/src/components/layout/__tests__/AdminSidebar.test.ts
import { describe, expect, it, vi } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { LayoutDashboard, ClipboardList, Store, UtensilsCrossed, BadgePercent, BarChart3, FileBarChart2, Users, Settings } from "lucide-react"

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/analytics/reports" }))
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}))

const { AdminSidebar } = await import("../AdminSidebar")

const navItems = [
  { key: "dashboard", href: "/admin", label: "Dashboard", icon: LayoutDashboard },
  { key: "menu", href: "/admin/menu", label: "Menu", icon: UtensilsCrossed },
  { key: "analytics", href: "/admin/analytics", label: "Analytics", icon: BarChart3 },
  { key: "reports", href: "/admin/analytics/reports", label: "Reports", icon: FileBarChart2 },
  { key: "promos", href: "/admin/promos", label: "Promos", icon: BadgePercent },
  { key: "employees", href: "/admin/employees", label: "Employees", icon: Users },
  { key: "settings", href: "/admin/settings", label: "Settings", icon: Settings },
]

function render(collapsed = false): string {
  return renderToStaticMarkup(
    React.createElement(AdminSidebar, {
      mobileOpen: false,
      onMobileClose: () => {},
      navItems,
      collapsed,
      onToggleCollapsed: () => {},
    }),
  )
}

describe("AdminSidebar grouping", () => {
  it("renders group labels in order and omits empty groups", () => {
    const html = render()
    expect(html).toContain("Overview")
    expect(html).toContain("Catalog")
    expect(html).toContain("Insights")
    expect(html).toContain("Admin")
    expect(html).not.toContain(">Operations<") // no orders/pos/... items passed
  })

  // Slice the opening <a ...> tag that owns this href, so neighbouring links
  // in the same group cannot leak their active class into the assertion.
  function linkTag(html: string, href: string): string {
    const idx = html.indexOf(`href="${href}"`)
    expect(idx).toBeGreaterThan(-1)
    return html.slice(idx, html.indexOf(">", idx) + 1)
  }

  it("marks only the longest matching href active", () => {
    const html = render()
    expect(linkTag(html, "/admin/analytics/reports")).toContain("bg-gold/15")
    expect(linkTag(html, "/admin/analytics")).not.toContain("bg-gold/15")
    expect(linkTag(html, "/admin/menu")).not.toContain("bg-gold/15")
  })

  it("hides group labels on collapsed desktop but keeps them for the mobile drawer", () => {
    expect(render(true)).toContain('class="hidden lg:block border-t border-white/8 pt-2"')
    // Group-label paragraphs carry lg:hidden only when collapsed; on mobile
    // (<lg) that class is inert, so the drawer still shows the labels.
    const labelIdx = render(true).indexOf("Overview")
    expect(render(true).slice(Math.max(0, labelIdx - 120), labelIdx)).toContain("lg:hidden")
    const expandedIdx = render(false).indexOf("Overview")
    expect(render(false).slice(Math.max(0, expandedIdx - 120), expandedIdx)).not.toContain("lg:hidden")
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run apps/web/src/components/layout/__tests__/AdminSidebar.test.ts`
Expected: FAIL — `Catalog` not found in markup (no group labels render today).

- [ ] **Step 3: Render groups in `AdminSidebar.tsx`**

Import `groupNavItems` from `@/lib/admin/nav-groups`; rewrite the `<nav>` block:

```tsx
<nav className="space-y-1 px-3">
  {groupNavItems(navItems).map((group, index) => (
    <div key={group.key} className="space-y-1">
      {index > 0 && collapsed && <div className="hidden lg:block border-t border-white/8 pt-2" />}
      <p className={cn(
        "px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70",
        collapsed && "lg:hidden"
      )}>
        {group.label}
      </p>
      {group.items.map((item) => { /* existing link + Tooltip rendering, unchanged */ })}
    </div>
  ))}
</nav>
```

Keep the existing per-item `Link`/`Tooltip` markup and active-item computation exactly as today (only the outer iteration changes).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run apps/web/src/components/layout/__tests__/AdminSidebar.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Typecheck + lint the app**

Run from repo root: `npm run typecheck && npm run lint`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/components/layout/AdminSidebar.tsx apps/web/src/components/layout/__tests__/AdminSidebar.test.ts
git commit -m "feat(admin): group sidebar navigation into labeled sections

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: Merchant settings subtitle

**Files:**
- Modify: `apps/merchant/lib/features/promos/presentation/screens/placeholder_more_screen.dart:124`
- Test: `apps/merchant/test/features/promos/presentation/screens/placeholder_more_screen_test.dart`

**Interfaces:**
- Consumes: `isAdminProvider`, `canManageStaffProvider`, `staffRoleProvider` from `lib/features/auth/providers/admin_auth_providers.dart`; `StaffRole` from `lib/core/constants/roles.dart` (has `StaffRole.admin`).
- Produces: no API change.

- [ ] **Step 1: Write the failing widget test**

```dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/promos/presentation/screens/placeholder_more_screen.dart';
import 'package:package_info_plus/package_info_plus.dart';

Future<void> pumpMore(WidgetTester tester, {required bool admin}) async {
  tester.view.physicalSize = const Size(800, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        isAdminProvider.overrideWithValue(admin),
        canManageStaffProvider.overrideWithValue(admin),
        staffRoleProvider.overrideWithValue(admin ? StaffRole.admin : null),
      ],
      child: const MaterialApp(home: Scaffold(body: PlaceholderMoreScreen())),
    ),
  );
  await tester.pump();
}

void main() {
  setUp(() {
    PackageInfo.setMockInitialValues(
      appName: 'Mad Krapow Merchant',
      packageName: 'com.madkrapow.merchant',
      version: '1.0.0',
      buildNumber: '1',
      buildSignature: '',
    );
  });

  testWidgets('admin sees the accurate settings description', (tester) async {
    await pumpMore(tester, admin: true);
    expect(
      find.text('Store hours, notice bar and printer settings'),
      findsOneWidget,
    );
    expect(find.text('HubboPOS integration and store config'), findsNothing);
  });

  testWidgets('non-admin does not see the settings tile', (tester) async {
    await pumpMore(tester, admin: false);
    expect(find.text('Settings'), findsNothing);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/merchant && flutter test test/features/promos/presentation/screens/placeholder_more_screen_test.dart`
Expected: FAIL — new subtitle not found (old string present).

- [ ] **Step 3: Replace the subtitle**

In `placeholder_more_screen.dart:124` change:

```dart
subtitle: const Text('HubboPOS integration and store config'),
```

to

```dart
subtitle: const Text('Store hours, notice bar and printer settings'),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/merchant && flutter test test/features/promos/presentation/screens/placeholder_more_screen_test.dart`
Expected: PASS, 2 tests.

- [ ] **Step 5: Analyze**

Run: `cd apps/merchant && flutter analyze`
Expected: no issues.

- [ ] **Step 6: Commit**

```bash
git add apps/merchant/lib/features/promos/presentation/screens/placeholder_more_screen.dart apps/merchant/test/features/promos/presentation/screens/placeholder_more_screen_test.dart
git commit -m "fix(merchant): replace stale HubboPOS settings description

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Branch setup (before Task 1)

```bash
git checkout -b feat/admin-sidebar-groups
```

## Final verification

- [ ] `npx vitest run apps/web/src/lib/admin/__tests__/nav-groups.test.ts apps/web/src/components/layout/__tests__/AdminSidebar.test.ts` → all pass
- [ ] `npm run typecheck && npm run lint` → exit 0
- [ ] `cd apps/merchant && flutter analyze && flutter test test/features/promos/presentation/screens/placeholder_more_screen_test.dart` → clean
- [ ] Manually confirm in `apps/web`: `AdminBottomNav` and `apps/web/src/app/admin/layout.tsx` have no diff (`git diff --stat`).
