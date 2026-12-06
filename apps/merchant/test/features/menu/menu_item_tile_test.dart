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
}
