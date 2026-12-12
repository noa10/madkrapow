import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/presentation/screens/kitchen_display_screen.dart';
import 'package:madkrapow_merchant/features/orders/presentation/widgets/advance_status_button.dart';
import 'package:madkrapow_merchant/features/orders/presentation/widgets/order_list_tile.dart';
import 'package:madkrapow_merchant/features/orders/providers/admin_order_providers.dart';
import 'package:madkrapow_merchant/features/orders/providers/kitchen_providers.dart';
import 'package:madkrapow_merchant/features/printing/data/auto_print_service.dart';
import 'package:madkrapow_merchant/features/printing/providers/printer_providers.dart';
import 'package:madkrapow_merchant/generated/tables/orders.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class MockRepository extends Mock implements MerchantOrderRepository {}

class MockChannel extends Mock implements RealtimeChannel {}

class MockAutoPrint extends Mock implements AutoPrintService {}

/// A fresh ticket so the kitchen board's 60-minute auto-hide keeps it visible.
String _recentCreatedAt() =>
    DateTime.now().subtract(const Duration(minutes: 5)).toIso8601String();

/// A ready counter take-away, as POS creates it.
OrdersRow _counterPickup({String status = 'ready', String? kitchenStatus}) =>
    OrdersRow.fromJson({
      'id': 'order-1',
      'order_number': 'MK-1',
      'status': status,
      'subtotal_cents': 1000,
      'total_cents': 1000,
      'created_at': _recentCreatedAt(),
      'fulfillment_type': 'asap',
      'source': 'counter',
      'delivery_type': 'self_pickup',
      'kitchen_status': ?kitchenStatus,
    });

/// A ready web pickup: no provider closes it, so staff complete it.
OrdersRow _webPickup({String status = 'ready'}) => OrdersRow.fromJson({
  'id': 'order-1',
  'order_number': 'MK-1',
  'status': status,
  'subtotal_cents': 1000,
  'total_cents': 1000,
  'created_at': _recentCreatedAt(),
  'fulfillment_type': 'asap',
  'source': 'web',
  'delivery_type': 'self_pickup',
});

/// A ready GrabFood pickup: Grab's callbacks own its lifecycle.
OrdersRow _grabPickup({String status = 'ready'}) => OrdersRow.fromJson({
  'id': 'order-1',
  'order_number': 'MK-1',
  'status': status,
  'subtotal_cents': 1000,
  'total_cents': 1000,
  'created_at': _recentCreatedAt(),
  'fulfillment_type': 'asap',
  'source': 'grabfood',
  'delivery_type': 'self_pickup',
});

List<Override> _baseOverrides(MockRepository repo) => [
  merchantOrderRepositoryProvider.overrideWithValue(repo),
  staffRoleProvider.overrideWithValue(StaffRole.admin),
  for (final tab in OrderTab.values)
    adminOrdersProvider(tab).overrideWith((ref) async => <OrdersRow>[]),
  kitchenOrderCardsProvider.overrideWith((ref) async => const []),
  // Never fetched; keeps invalidation from reaching Supabase.
  adminOrderDetailProvider(
    'order-1',
  ).overrideWith((ref) => Completer<OrderDetail>().future),
];

Future<void> _pump(
  WidgetTester tester,
  Widget child, {
  required MockRepository repo,
  List<Override> extraOverrides = const [],
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [..._baseOverrides(repo), ...extraOverrides],
      child: MaterialApp(home: Scaffold(body: child)),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('order list completes a ready counter take-away', (tester) async {
    final repo = MockRepository();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});

    await _pump(
      tester,
      SingleChildScrollView(child: OrderListTile(order: _counterPickup())),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsOneWidget);
    expect(find.text('Mark as Ready'), findsNothing);

    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();

    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
  });

  testWidgets('order list completes a ready web pickup', (tester) async {
    final repo = MockRepository();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});

    await _pump(
      tester,
      SingleChildScrollView(child: OrderListTile(order: _webPickup())),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsOneWidget);
    expect(find.text('Mark as Ready'), findsNothing);

    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();

    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
  });

  testWidgets('order list leaves a ready Grab pickup alone', (tester) async {
    final repo = MockRepository();

    await _pump(
      tester,
      SingleChildScrollView(child: OrderListTile(order: _grabPickup())),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsNothing);
    expect(find.text('Mark as Ready'), findsNothing);
  });

  testWidgets('detail completes a ready counter take-away', (tester) async {
    final repo = MockRepository();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});

    await _pump(
      tester,
      const AdvanceStatusButton(
        orderId: 'order-1',
        currentStatus: 'ready',
        source: 'counter',
        deliveryType: 'self_pickup',
      ),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsOneWidget);
    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();

    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
  });

  testWidgets('detail completes a ready web pickup', (tester) async {
    final repo = MockRepository();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});

    await _pump(
      tester,
      const AdvanceStatusButton(
        orderId: 'order-1',
        currentStatus: 'ready',
        source: 'web',
        deliveryType: 'self_pickup',
      ),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsOneWidget);
    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();

    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
  });

  testWidgets('detail leaves a ready Grab pickup alone', (tester) async {
    final repo = MockRepository();

    await _pump(
      tester,
      const AdvanceStatusButton(
        orderId: 'order-1',
        currentStatus: 'ready',
        source: 'grabfood',
        deliveryType: 'self_pickup',
      ),
      repo: repo,
    );

    expect(find.text('Complete Order'), findsNothing);
  });

  for (final (current, label, next) in [
    ('paid', 'Start Preparing', 'preparing'),
    ('preparing', 'Mark Ready', 'ready'),
  ]) {
    testWidgets(
      'delivered counter pickup progresses kitchen $current to $next',
      (tester) async {
        final repo = MockRepository();
        final channel = MockChannel();
        final printer = MockAutoPrint();
        when(
          () => repo.updateKitchenStatus('order-1', next),
        ).thenAnswer((_) async {});
        when(
          () => repo.subscribeToNewOrders(onNewOrder: any(named: 'onNewOrder')),
        ).thenReturn(channel);
        when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
        when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);
        await _pump(
          tester,
          const KitchenDisplayScreen(),
          repo: repo,
          extraOverrides: [
            autoPrintServiceProvider.overrideWithValue(printer),
            kitchenOrderCardsProvider.overrideWith(
              (ref) async => [
                KitchenOrderCardData(
                  order: _counterPickup(
                    status: 'delivered',
                    kitchenStatus: current,
                  ),
                  items: const [],
                ),
              ],
            ),
          ],
        );
        expect(
          find.text(current == 'paid' ? 'Paid' : 'Preparing'),
          findsOneWidget,
        );
        expect(find.text('Delivered'), findsNothing);
        await tester.ensureVisible(find.text(label));
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
        verify(() => repo.updateKitchenStatus('order-1', next)).called(1);
        verifyNever(() => repo.updateOrderStatus(any(), any()));
      },
    );
  }

  testWidgets(
    'kitchen hides a delivered counter pickup whose kitchen work is done',
    (tester) async {
      final repo = MockRepository();
      final channel = MockChannel();
      final printer = MockAutoPrint();
      when(
        () => repo.subscribeToNewOrders(onNewOrder: any(named: 'onNewOrder')),
      ).thenReturn(channel);
      when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
      when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);
      await _pump(
        tester,
        const KitchenDisplayScreen(),
        repo: repo,
        extraOverrides: [
          autoPrintServiceProvider.overrideWithValue(printer),
          kitchenOrderCardsProvider.overrideWith(
            (ref) async => [
              KitchenOrderCardData(
                order: _counterPickup(
                  status: 'delivered',
                  kitchenStatus: 'ready',
                ),
                items: const [],
              ),
            ],
          ),
        ],
      );
      expect(find.text('No Active Orders'), findsOneWidget);
      expect(find.text('1 active order'), findsNothing);
      expect(find.text('MK-1'), findsNothing);
      expect(find.text('Complete Order'), findsNothing);
    },
  );

  testWidgets('kitchen keeps legacy ready counter take-away completion', (
    tester,
  ) async {
    final repo = MockRepository();
    final channel = MockChannel();
    final printer = MockAutoPrint();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});
    when(
      () => repo.subscribeToNewOrders(onNewOrder: any(named: 'onNewOrder')),
    ).thenReturn(channel);
    when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
    when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);
    await _pump(
      tester,
      const KitchenDisplayScreen(),
      repo: repo,
      extraOverrides: [
        autoPrintServiceProvider.overrideWithValue(printer),
        kitchenOrderCardsProvider.overrideWith(
          (ref) async => [
            KitchenOrderCardData(
              order: _counterPickup(status: 'ready'),
              items: const [],
            ),
          ],
        ),
      ],
    );
    expect(find.text('Complete Order'), findsOneWidget);
    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();
    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
    verifyNever(() => repo.updateKitchenStatus(any(), any()));
  });

  testWidgets('kitchen completes a ready web pickup', (tester) async {
    final repo = MockRepository();
    final channel = MockChannel();
    final printer = MockAutoPrint();
    when(
      () => repo.updateOrderStatus('order-1', 'delivered'),
    ).thenAnswer((_) async {});
    when(
      () => repo.subscribeToNewOrders(onNewOrder: any(named: 'onNewOrder')),
    ).thenReturn(channel);
    when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
    when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);

    await _pump(
      tester,
      const KitchenDisplayScreen(),
      repo: repo,
      extraOverrides: [
        autoPrintServiceProvider.overrideWithValue(printer),
        kitchenOrderCardsProvider.overrideWith(
          (ref) async => [
            KitchenOrderCardData(order: _webPickup(), items: const []),
          ],
        ),
      ],
    );

    expect(find.text('Complete Order'), findsOneWidget);
    await tester.tap(find.text('Complete Order'));
    await tester.pumpAndSettle();

    verify(() => repo.updateOrderStatus('order-1', 'delivered')).called(1);
  });

  testWidgets('kitchen leaves a ready Grab pickup alone', (tester) async {
    final repo = MockRepository();
    final channel = MockChannel();
    final printer = MockAutoPrint();
    when(
      () => repo.subscribeToNewOrders(onNewOrder: any(named: 'onNewOrder')),
    ).thenReturn(channel);
    when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
    when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);

    await _pump(
      tester,
      const KitchenDisplayScreen(),
      repo: repo,
      extraOverrides: [
        autoPrintServiceProvider.overrideWithValue(printer),
        kitchenOrderCardsProvider.overrideWith(
          (ref) async => [
            KitchenOrderCardData(order: _grabPickup(), items: const []),
          ],
        ),
      ],
    );

    expect(find.text('Complete Order'), findsNothing);
  });
}
