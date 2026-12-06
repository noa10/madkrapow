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
    await pumpToggle(tester, repo: repo, menuItem: item(), watchMenu: true);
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
    expect(tester.widget<Switch>(find.byType(Switch)).onChanged, isNotNull);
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

  testWidgets('keeps the optimistic value through external flips mid-save', (
    tester,
  ) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item(available: true));

    await tester.tap(find.byType(Switch));
    await tester.pump();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);

    // Another device disables, then re-enables the item while our PATCH is
    // still in flight. Neither snapshot may clobber the optimistic value.
    await pumpToggle(tester, repo: repo, menuItem: item(available: false));
    await pumpToggle(tester, repo: repo, menuItem: item(available: true));
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    expect(tester.widget<Switch>(find.byType(Switch)).onChanged, isNull);

    repo.pending!.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('re-syncs when a post-save snapshot disagrees with the switch', (
    tester,
  ) async {
    final repo = ToggleFake()..pending = Completer<void>();
    await pumpToggle(tester, repo: repo, menuItem: item(available: false));

    await tester.tap(find.byType(Switch));
    await tester.pump();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);

    // The write lands, but the snapshots we process afterwards still carry
    // the pre-save value (coalesced realtime / stale read). The switch must
    // follow the data instead of trusting its own optimistic value forever.
    await pumpToggle(tester, repo: repo, menuItem: item(available: false));
    repo.pending!.complete();
    await tester.pumpAndSettle();
    await pumpToggle(tester, repo: repo, menuItem: item(available: false));

    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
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
