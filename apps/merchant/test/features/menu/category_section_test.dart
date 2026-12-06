import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/menu/data/menu_repository.dart';
import 'package:madkrapow_merchant/features/menu/presentation/widgets/category_section.dart';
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

MenuItemsRow row(String id, String name) => MenuItemsRow(
  id: id,
  categoryId: categoryId,
  name: name,
  priceCents: 1200,
  isAvailable: true,
);

class SectionFake extends Fake implements MenuRepository {
  SectionFake({this.error});

  final Object? error;
  final calls = <(String, bool)>[];
  final reorderCalls = <List<String>>[];
  Completer<void>? pending;

  @override
  Future<void> toggleItemAvailability(String itemId, bool isAvailable) async {
    calls.add((itemId, isAvailable));
    if (pending != null) await pending!.future;
    if (error != null) throw error!;
  }

  @override
  Future<void> reorderItems(List<String> itemIds) async {
    reorderCalls.add(itemIds);
  }
}

/// Pumps the section inside a stateful host; [read] supplies the current items
/// on every build. Returns the host's [StateSetter] so the test can simulate a
/// provider refresh mid-gesture.
Future<StateSetter> pumpSection(
  WidgetTester tester, {
  required SectionFake repo,
  required List<MenuItemsRow> Function() read,
}) async {
  late StateSetter hostSetState;
  await tester.pumpWidget(
    ProviderScope(
      overrides: [menuRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp(
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, setState) {
              hostSetState = setState;
              return CategorySection(
                category: CategoriesRow(id: categoryId, name: 'Food'),
                items: read(),
              );
            },
          ),
        ),
      ),
    ),
  );
  return hostSetState;
}

void main() {
  testWidgets('keeps the optimistic value when the section refreshes mid-save', (
    tester,
  ) async {
    final repo = SectionFake()..pending = Completer<void>();
    var items = [item(available: true)];
    late StateSetter refresh;

    await tester.pumpWidget(
      ProviderScope(
        overrides: [menuRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) {
                refresh = setState;
                return CategorySection(
                  category: CategoriesRow(id: categoryId, name: 'Food'),
                  items: items,
                );
              },
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byType(Switch));
    await tester.pump();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);

    // A provider refresh rebuilds the section with the stale server value
    // while the PATCH is still in flight.
    refresh(() => items = [item(available: true)]);
    await tester.pump();

    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    expect(tester.widget<Switch>(find.byType(Switch)).onChanged, isNull);

    repo.pending!.complete();
    await tester.pumpAndSettle();
    expect(repo.calls, hasLength(1));
  });

  testWidgets('reverts and reports a failed save after a mid-save refresh', (
    tester,
  ) async {
    final repo = SectionFake(error: Exception('offline'))
      ..pending = Completer<void>();
    var items = [item(available: true)];
    late StateSetter refresh;

    await tester.pumpWidget(
      ProviderScope(
        overrides: [menuRepositoryProvider.overrideWithValue(repo)],
        child: MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) {
                refresh = setState;
                return CategorySection(
                  category: CategoriesRow(id: categoryId, name: 'Food'),
                  items: items,
                );
              },
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.byType(Switch));
    await tester.pump();
    refresh(() => items = [item(available: true)]);
    await tester.pump();

    repo.pending!.complete();
    await tester.pumpAndSettle();

    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
    expect(
      find.textContaining('Failed to update availability'),
      findsOneWidget,
    );
  });

  testWidgets('does not crash when the item disappears mid-save', (
    tester,
  ) async {
    final repo = SectionFake()..pending = Completer<void>();
    var items = [item(available: true)];

    final refresh = await pumpSection(
      tester,
      repo: repo,
      read: () => items,
    );

    await tester.tap(find.byType(Switch));
    await tester.pump();

    // A realtime delete removes the row while the PATCH is still in flight.
    refresh(() => items = []);
    await tester.pump();

    repo.pending!.complete();
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.byType(Switch), findsNothing);
    expect(find.text('No items in this category'), findsOneWidget);
  });

  testWidgets('defers a mid-drag refresh and persists the order seen', (
    tester,
  ) async {
    final repo = SectionFake();
    const idAlpha = '11111111-1111-4111-8111-111111111111';
    const idBravo = '22222222-2222-4222-8222-222222222222';
    const idCharlie = '33333333-3333-4333-8333-333333333333';
    var items = [
      row(idAlpha, 'Alpha'),
      row(idBravo, 'Bravo'),
      row(idCharlie, 'Charlie'),
    ];

    final refresh = await pumpSection(
      tester,
      repo: repo,
      read: () => items,
    );

    final rowHeight =
        tester.getTopLeft(find.text('Bravo')).dy -
        tester.getTopLeft(find.text('Alpha')).dy;

    // Long-press the first drag handle and start dragging Alpha down.
    final gesture = await tester.startGesture(
      tester.getCenter(find.byIcon(Icons.drag_handle).first),
    );
    await tester.pump(kLongPressTimeout);
    await gesture.moveBy(Offset(0, rowHeight * 2.2));
    await tester.pump();

    // A realtime refresh arrives mid-drag with a different order. The rows
    // under the finger must stay the ones the drag started with.
    refresh(() => items = [
      row(idCharlie, 'Charlie'),
      row(idAlpha, 'Alpha'),
      row(idBravo, 'Bravo'),
    ]);
    await tester.pump();

    expect(
      tester.getTopLeft(find.text('Bravo')).dy,
      lessThan(tester.getTopLeft(find.text('Charlie')).dy),
      reason: 'the drag must keep working on the rows the user saw',
    );

    // Drop Alpha below Bravo; the persisted order must match what the user
    // saw, not whatever arrived mid-drag.
    await gesture.up();
    await tester.pumpAndSettle();

    expect(repo.reorderCalls, [
      [idBravo, idAlpha, idCharlie],
    ]);
  });

  testWidgets('applies a deferred refresh when the drag ends in place', (
    tester,
  ) async {
    final repo = SectionFake();
    const idAlpha = '11111111-1111-4111-8111-111111111111';
    const idBravo = '22222222-2222-4222-8222-222222222222';
    const idCharlie = '33333333-3333-4333-8333-333333333333';
    var items = [
      row(idAlpha, 'Alpha'),
      row(idBravo, 'Bravo'),
      row(idCharlie, 'Charlie'),
    ];

    final refresh = await pumpSection(
      tester,
      repo: repo,
      read: () => items,
    );

    // Long-press and wiggle without moving to another slot.
    final gesture = await tester.startGesture(
      tester.getCenter(find.byIcon(Icons.drag_handle).first),
    );
    await tester.pump(kLongPressTimeout);
    await gesture.moveBy(const Offset(0, 20));
    await tester.pump();

    refresh(() => items = [
      row(idCharlie, 'Charlie'),
      row(idAlpha, 'Alpha'),
      row(idBravo, 'Bravo'),
    ]);
    await tester.pump();

    // Still the old order while the finger is down.
    expect(
      tester.getTopLeft(find.text('Bravo')).dy,
      lessThan(tester.getTopLeft(find.text('Charlie')).dy),
    );

    await gesture.up();
    await tester.pumpAndSettle();

    // The deferred snapshot is applied once the drag ends.
    expect(
      tester.getTopLeft(find.text('Charlie')).dy,
      lessThan(tester.getTopLeft(find.text('Alpha')).dy),
    );
    expect(
      tester.getTopLeft(find.text('Alpha')).dy,
      lessThan(tester.getTopLeft(find.text('Bravo')).dy),
    );
    expect(repo.reorderCalls, isEmpty);
  });
}
