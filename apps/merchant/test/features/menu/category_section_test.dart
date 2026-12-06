import 'dart:async';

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

class SectionFake extends Fake implements MenuRepository {
  SectionFake({this.error});

  final Object? error;
  final calls = <(String, bool)>[];
  Completer<void>? pending;

  @override
  Future<void> toggleItemAvailability(String itemId, bool isAvailable) async {
    calls.add((itemId, isAvailable));
    if (pending != null) await pending!.future;
    if (error != null) throw error!;
  }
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
}
