import 'dart:async';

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
  TileFake({this.error});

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
        builder: (context, state) =>
            Scaffold(body: MenuItemTile(item: menuItem)),
      ),
      GoRoute(
        path: '/menu/items/:id',
        builder: (context, state) =>
            Text('editor ${state.pathParameters['id']}'),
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

/// Pumps the tile inside a stateful host so the test can rebuild it with new
/// item data, the way a provider refresh would. [read] supplies the current
/// item on every build. Returns the host's [StateSetter].
Future<StateSetter> pumpTileHost(
  WidgetTester tester, {
  required TileFake repo,
  required MenuItemsRow Function() read,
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
              return MenuItemTile(item: read());
            },
          ),
        ),
      ),
    ),
  );
  return hostSetState;
}

void main() {
  testWidgets('shows the availability toggle beside the chevron', (
    tester,
  ) async {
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
    await pumpTile(tester, menuItem: item(available: false), repo: TileFake());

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

  testWidgets('strikes the row through while the save is in flight', (
    tester,
  ) async {
    final repo = TileFake()..pending = Completer<void>();
    var menuItem = item(available: true);

    await pumpTileHost(
      tester,
      repo: repo,
      read: () => menuItem,
    );

    await tester.tap(find.byType(Switch));
    await tester.pump();

    // The row chrome must reflect the optimistic value immediately, not only
    // after the refetch lands.
    final title = tester.widget<Text>(find.text('Rice'));
    expect(title.style?.decoration, TextDecoration.lineThrough);
    expect(
      find.byWidgetPredicate((w) => w is Opacity && w.opacity == 0.5),
      findsOneWidget,
      reason: 'the leading thumbnail must dim while optimistically unavailable',
    );

    repo.pending!.complete();
    await tester.pumpAndSettle();
  });

  testWidgets('restores the row chrome when the save fails', (tester) async {
    final repo = TileFake(error: Exception('offline'));
    final menuItem = item(available: true);

    await pumpTileHost(
      tester,
      repo: repo,
      read: () => menuItem,
    );

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    final title = tester.widget<Text>(find.text('Rice'));
    expect(title.style?.decoration, isNull);
    expect(
      find.byWidgetPredicate((w) => w is Opacity && w.opacity < 1.0),
      findsNothing,
      reason: 'the dimming must be undone when the save reverts',
    );
  });

  testWidgets('follows a later external flip once the data catches up', (
    tester,
  ) async {
    final repo = TileFake();
    var menuItem = item(available: true);

    final refresh = await pumpTileHost(
      tester,
      repo: repo,
      read: () => menuItem,
    );

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    // The refetch lands with the new value; the chrome must come from the
    // data again, so a later external flip is still reflected.
    refresh(() => menuItem = item(available: false));
    await tester.pumpAndSettle();
    expect(
      tester.widget<Text>(find.text('Rice')).style?.decoration,
      TextDecoration.lineThrough,
    );

    refresh(() => menuItem = item(available: true));
    await tester.pumpAndSettle();
    expect(
      tester.widget<Text>(find.text('Rice')).style?.decoration,
      isNull,
      reason: 'the chrome override must be dropped once the data catches up',
    );
  });
}
