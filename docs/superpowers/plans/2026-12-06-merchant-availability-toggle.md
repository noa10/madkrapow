# Merchant Availability Toggle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the web admin's availability switch on every row of the merchant app's Menu Management page, saving optimistically and reverting on failure.

**Architecture:** Turn the unused `AvailabilityToggle` into a `ConsumerStatefulWidget` that owns its optimistic value and in-flight guard, then mount it in `MenuItemTile`'s `trailing` beside the chevron. Grab sync needs no client work: `menu_items.is_available` changes fire the `grabfood_refresh_menu_items` trigger, which queues a `grabfood_menu_refresh` row.

**Tech Stack:** Flutter, Riverpod (`ConsumerStatefulWidget`), GoRouter, `MenuRepository.toggleItemAvailability` → `PATCH /api/admin/menu/items/:id`.

**Spec:** `docs/superpowers/specs/2026-12-06-merchant-availability-toggle-design.md`

## Global Constraints

- Work in the worktree `/Users/khairulanwar/dev/madkrapow/.claude/worktrees/merchant-availability-toggle`, branch `feat/merchant-availability-toggle`; all paths below are relative to `apps/merchant` unless prefixed.
- No new dependencies.
- Prices stay in cents; this feature does not touch pricing.
- Exact snackbar copy: `Failed to update availability: $e`, background `AppColors.danger`.
- Conventional commits: `<type>: <description>`.
- `flutter analyze` must report no issues and `flutter test` must be fully green before delivery.
- Do not commit `analysis_options.yaml` or `pubspec.lock` churn produced by `flutter pub get`; restore them before the first commit.

## Review Focus

- Double-tapping the switch while a PATCH is in flight must not send a second PATCH or flip twice.
- A realtime provider refresh arriving mid-save must not clobber the optimistic value; once idle, an external update must win.
- Navigating away (widget disposed) before the PATCH resolves must not call `setState` or show a snackbar.
- A thrown `AuthRequiredException` or network error must revert the switch to the server value, not leave the tapped value showing.
- Tapping anywhere on an unavailable row outside the switch must still open the item editor.

## File Structure

- `lib/features/menu/presentation/widgets/availability_toggle.dart` — owns the optimistic value, in-flight guard, revert and provider invalidation.
- `lib/features/menu/presentation/widgets/menu_item_tile.dart` — composes the toggle into the row's trailing slot; navigation stays on the row.
- `test/features/menu/availability_toggle_test.dart` — toggle behavior against a fake repository.
- `test/features/menu/menu_item_tile_test.dart` — row composition and tap-target behavior.
- `test/features/menu/menu_api_client_test.dart` — regression coverage for the availability-only PATCH body.

---

### Task 1: Lock the API contract

**Files:**
- Modify: `test/features/menu/menu_api_client_test.dart`

**Interfaces:**
- Consumes: `MenuApiClient.updateMenuItem(String itemId, {String? name, String? description, int? priceCents, String? imageUrl, bool? isAvailable, bool? isSignature, String? categoryId, int? sortOrder})` and `.withTestHeaders(Map<String, String>)`.
- Produces: nothing later tasks import; this task only pins the request body.

- [ ] **Step 1: Restore unrelated pub churn and commit the design doc**

```bash
cd /Users/khairulanwar/dev/madkrapow/.claude/worktrees/merchant-availability-toggle
git checkout -- apps/merchant/analysis_options.yaml apps/merchant/pubspec.lock
git status --short
git add docs/superpowers/specs/2026-12-06-merchant-availability-toggle-design.md
git commit -m "docs: design merchant availability toggle"
```

Expected: `git status --short` shows only the design doc before the add, and the commit contains only that file.

- [ ] **Step 2: Write the failing test**

Append to `test/features/menu/menu_api_client_test.dart` inside `main()`:

```dart
test('availability-only update sends only is_available', () async {
  http.Request? captured;
  final client = MenuApiClient(
    SupabaseClient('https://example.supabase.co', 'test-key'),
    httpClient: MockClient((request) async {
      captured = request;
      return http.Response(
        jsonEncode({
          'data': {'id': 'i', 'is_available': false},
        }),
        200,
      );
    }),
  ).withTestHeaders({'Content-Type': 'application/json'});

  await client.updateMenuItem('i', isAvailable: false);

  expect(captured!.method, 'PATCH');
  expect(captured!.url.path, '/api/admin/menu/items/i');
  expect(jsonDecode(captured!.body), {'is_available': false});
});
```

- [ ] **Step 3: Run the test**

Run: `flutter test test/features/menu/menu_api_client_test.dart`
Expected: PASS. The implementation already exists; this test is the regression lock for the body the toggle depends on. If it fails, stop and report — do not change `menu_api_client.dart` in this task.

- [ ] **Step 4: Commit**

```bash
git add test/features/menu/menu_api_client_test.dart
git commit -m "test: lock the availability-only menu item patch body"
```

---

### Task 2: Optimistic, guarded `AvailabilityToggle`

**Files:**
- Modify: `lib/features/menu/presentation/widgets/availability_toggle.dart`
- Create: `test/features/menu/availability_toggle_test.dart`

**Interfaces:**
- Consumes: `MenuRepository.toggleItemAvailability(String itemId, bool isAvailable)`, `menuRepositoryProvider`, `categoriesWithItemsProvider`, `MenuItemsRow.isAvailable`, `AppColors.danger`.
- Produces: `AvailabilityToggle` stays a single constructor `const AvailabilityToggle({super.key, required MenuItemsRow item})`; later tasks mount it by type only. It renders exactly one `Switch` wrapped in `Semantics(label: 'Availability for <name>')`.

- [ ] **Step 1: Write the failing tests**

Create `test/features/menu/availability_toggle_test.dart`:

```dart
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/menu/data/menu_repository.dart';
import 'package:madkrapow_merchant/features/menu/presentation/widgets/availability_toggle.dart';
import 'package:madkrapow_merchant/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_merchant/generated/database.dart';

const categoryId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

MenuItemsRow item({bool available = true}) => MenuItemsRow(
  id: itemId,
  categoryId: categoryId,
  name: 'Rice',
  priceCents: 1200,
  isAvailable: available,
);

class ToggleFake extends Fake implements MenuRepository {
  ToggleFake({this.error});

  final Object? error;
  final calls = <(String, bool)>[];
  Completer<void>? pending;
  int fetchCategoriesCalls = 0;

  @override
  Future<void> toggleItemAvailability(String itemId, bool isAvailable) async {
    calls.add((itemId, isAvailable));
    if (pending != null) await pending!.future;
    if (error != null) throw error!;
  }

  @override
  Future<List<CategoriesRow>> fetchCategories() async {
    fetchCategoriesCalls++;
    return [CategoriesRow(id: categoryId, name: 'Food')];
  }

  @override
  Future<List<MenuItemsRow>> fetchMenuItems({String? categoryId}) async =>
      [item()];
}

Future<void> pumpToggle(
  WidgetTester tester, {
  required ToggleFake repo,
  required MenuItemsRow menuItem,
  bool watchMenu = false,
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [menuRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              if (watchMenu)
                Consumer(
                  builder: (context, ref, _) {
                    ref.watch(categoriesWithItemsProvider);
                    return const SizedBox.shrink();
                  },
                ),
              AvailabilityToggle(item: menuItem),
            ],
          ),
        ),
      ),
    ),
  );
}

void main() {
  testWidgets('shows the item current availability', (tester) async {
    final repo = ToggleFake();
    await pumpToggle(tester, repo: repo, menuItem: item(available: true));
    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);

    await pumpToggle(tester, repo: repo, menuItem: item(available: false));
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
  });

  testWidgets('optimistically flips and sends the new value', (tester) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item());

    await tester.tap(find.byType(Switch));
    await tester.pump();

    expect(repo.calls, [(itemId, false)]);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);

    repo.pending!.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('ignores taps while a save is in flight', (tester) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item());

    await tester.tap(find.byType(Switch));
    await tester.pump();
    expect(tester.widget<Switch>(find.byType(Switch)).onChanged, isNull);

    await tester.tap(find.byType(Switch), warnIfMissed: false);
    await tester.pump();
    expect(repo.calls, hasLength(1));

    repo.pending!.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('refreshes the menu after a successful save', (tester) async {
    final repo = ToggleFake();
    await pumpToggle(
      tester,
      repo: repo,
      menuItem: item(),
      watchMenu: true,
    );
    await tester.pumpAndSettle();
    final before = repo.fetchCategoriesCalls;

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    expect(repo.fetchCategoriesCalls, greaterThan(before));
  });

  testWidgets('reverts and reports a failed save', (tester) async {
    final repo = ToggleFake(error: Exception('offline'));
    await pumpToggle(tester, repo: repo, menuItem: item());

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
    expect(
      find.textContaining('Failed to update availability'),
      findsOneWidget,
    );
  });

  testWidgets('follows an external update when idle', (tester) async {
    final repo = ToggleFake();
    await pumpToggle(tester, repo: repo, menuItem: item(available: true));
    await pumpToggle(tester, repo: repo, menuItem: item(available: false));

    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
  });

  testWidgets('does not clobber an optimistic value mid-save', (tester) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item(available: true));

    await tester.tap(find.byType(Switch));
    await tester.pump();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);

    await pumpToggle(tester, repo: repo, menuItem: item(available: true));
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);

    repo.pending!.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('survives disposal before the save resolves', (tester) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item());

    await tester.tap(find.byType(Switch));
    await tester.pump();
    await tester.pumpWidget(const SizedBox.shrink());

    repo.pending!.complete();
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
  });
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `flutter test test/features/menu/availability_toggle_test.dart`
Expected: FAIL — the optimistic value never flips before the save resolves, the switch stays enabled mid-save, and a mid-save rebuild resets to the item's value.

- [ ] **Step 3: Implement the stateful toggle**

Rewrite `lib/features/menu/presentation/widgets/availability_toggle.dart`:

```dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../generated/database.dart';
import '../../providers/menu_providers.dart';

class AvailabilityToggle extends ConsumerStatefulWidget {
  const AvailabilityToggle({super.key, required this.item});

  final MenuItemsRow item;

  @override
  ConsumerState<AvailabilityToggle> createState() => _AvailabilityToggleState();
}

class _AvailabilityToggleState extends ConsumerState<AvailabilityToggle> {
  late bool _value;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _value = widget.item.isAvailable;
  }

  @override
  void didUpdateWidget(covariant AvailabilityToggle oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!_saving && oldWidget.item.isAvailable != widget.item.isAvailable) {
      _value = widget.item.isAvailable;
    }
  }

  Future<void> _toggle(bool value) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _value = value;
    });
    try {
      await ref
          .read(menuRepositoryProvider)
          .toggleItemAvailability(widget.item.id, value);
      if (!mounted) return;
      setState(() => _saving = false);
      ref.invalidate(categoriesWithItemsProvider);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _value = widget.item.isAvailable;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Failed to update availability: $e'),
          backgroundColor: AppColors.danger,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Availability for ${widget.item.name}',
      toggled: _value,
      child: Switch(
        value: _value,
        onChanged: _saving ? null : _toggle,
      ),
    );
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `flutter test test/features/menu/availability_toggle_test.dart`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add lib/features/menu/presentation/widgets/availability_toggle.dart test/features/menu/availability_toggle_test.dart
git commit -m "feat(merchant): make the menu availability toggle optimistic"
```

---

### Task 3: Mount the toggle on each menu row

**Files:**
- Modify: `lib/features/menu/presentation/widgets/menu_item_tile.dart`
- Create: `test/features/menu/menu_item_tile_test.dart`

**Interfaces:**
- Consumes: `AvailabilityToggle(item: MenuItemsRow)` from Task 2; `MenuItemTile({super.key, required MenuItemsRow item})` already exists and keeps its signature.
- Produces: `MenuItemTile` renders one `AvailabilityToggle` and one `Icons.chevron_right` in `trailing`; the row still pushes `/menu/items/<id>`.

- [ ] **Step 1: Write the failing tests**

Create `test/features/menu/menu_item_tile_test.dart`:

```dart
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_merchant/features/menu/data/menu_repository.dart';
import 'package:madkrapow_merchant/features/menu/presentation/widgets/availability_toggle.dart';
import 'package:madkrapow_merchant/features/menu/presentation/widgets/menu_item_tile.dart';
import 'package:madkrapow_merchant/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_merchant/generated/database.dart';

const categoryId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

class TileFake extends Fake implements MenuRepository {
  final calls = <(String, bool)>[];

  @override
  Future<void> toggleItemAvailability(String itemId, bool isAvailable) async {
    calls.add((itemId, isAvailable));
  }
}

MenuItemsRow item({bool available = true}) => MenuItemsRow(
  id: itemId,
  categoryId: categoryId,
  name: 'Rice',
  priceCents: 1200,
  isAvailable: available,
);

Future<GoRouter> pumpTile(
  WidgetTester tester, {
  required MenuItemsRow menuItem,
  required TileFake repo,
}) async {
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => Scaffold(body: MenuItemTile(item: menuItem)),
      ),
      GoRoute(
        path: '/menu/items/:id',
        builder: (context, state) => Text('editor ${state.pathParameters['id']}'),
      ),
    ],
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [menuRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return router;
}

void main() {
  testWidgets('shows the availability toggle beside the chevron', (tester) async {
    await pumpTile(tester, menuItem: item(), repo: TileFake());

    expect(find.byType(AvailabilityToggle), findsOneWidget);
    expect(find.byIcon(Icons.chevron_right), findsOneWidget);
  });

  testWidgets('opens the item editor when the row is tapped', (tester) async {
    final router = await pumpTile(tester, menuItem: item(), repo: TileFake());

    await tester.tap(find.text('Rice'));
    await tester.pumpAndSettle();

    expect(find.text('editor $itemId'), findsOneWidget);
    expect(router.state.uri.path, '/menu/items/$itemId');
  });

  testWidgets('opens the editor for an unavailable row too', (tester) async {
    await pumpTile(
      tester,
      menuItem: item(available: false),
      repo: TileFake(),
    );

    await tester.tap(find.text('Rice'));
    await tester.pumpAndSettle();

    expect(find.text('editor $itemId'), findsOneWidget);
  });

  testWidgets('tapping the switch does not open the editor', (tester) async {
    final repo = TileFake();
    final router = await pumpTile(tester, menuItem: item(), repo: repo);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    expect(repo.calls, [(itemId, false)]);
    expect(router.state.uri.path, '/');
    expect(find.byType(AvailabilityToggle), findsOneWidget);
  });
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `flutter test test/features/menu/menu_item_tile_test.dart`
Expected: FAIL — `AvailabilityToggle` is not found in the tile.

- [ ] **Step 3: Compose the toggle into `trailing`**

In `lib/features/menu/presentation/widgets/menu_item_tile.dart`:

Add `import 'availability_toggle.dart';` and replace

```dart
      trailing: const Icon(Icons.chevron_right),
```

with

```dart
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          AvailabilityToggle(item: item),
          const Icon(Icons.chevron_right),
        ],
      ),
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `flutter test test/features/menu/menu_item_tile_test.dart`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add lib/features/menu/presentation/widgets/menu_item_tile.dart test/features/menu/menu_item_tile_test.dart
git commit -m "feat(merchant): show availability toggle on each menu row"
```

---

### Task 4: Verify and deliver

**Files:** none modified.

**Interfaces:** none.

- [ ] **Step 1: Run the analyzer**

Run: `flutter analyze`
Expected: `No issues found!`

- [ ] **Step 2: Run the full test suite**

Run: `flutter test`
Expected: `All tests passed!` with at least the 518 baseline tests plus the 13 new ones.

- [ ] **Step 3: Confirm only intended files changed**

```bash
cd /Users/khairulanwar/dev/madkrapow/.claude/worktrees/merchant-availability-toggle
git status --short
git log --oneline master..HEAD
```

Expected: clean tree; exactly the design-doc, API-test, toggle, and tile commits above. If `analysis_options.yaml` or `pubspec.lock` appears, restore it and do not commit.

- [ ] **Step 4: Push and open the PR**

```bash
git push -u origin feat/merchant-availability-toggle
gh pr create --base master --title "feat(merchant): availability toggle on the menu page" --body "$(cat <<'EOF'
## Summary
- Make the merchant app's `AvailabilityToggle` optimistic, guarded against double taps, and reverting on failure
- Show the switch on every Menu Management row beside the chevron; row tap still opens the editor
- Grab sync is automatic via the `grabfood_refresh_menu_items` trigger

## Test plan
- `flutter analyze`
- `flutter test` (518 baseline + 13 new)

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

Expected: PR URL printed, targeting `master`.

- [ ] **Step 5: Create the Trello card**

Use the browser MCP (`mcp__magpie__browse__execute`) on board Bakaris Enterprise `6ade649f131cbb4e4bae280f`, list **Madkrapow doing** `...280d` (verify the list from the board view; do not rely on option index alone). Card title: `Merchant app: availability toggle on the menu page`. Description: what changed, the PR URL, and the verification commands from Steps 1–2. Confirm the card appears in Madkrapow doing, then close the browser tab.
