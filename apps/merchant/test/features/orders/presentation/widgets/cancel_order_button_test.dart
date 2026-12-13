import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/presentation/widgets/cancel_order_button.dart';
import 'package:madkrapow_merchant/features/orders/providers/admin_order_providers.dart';
import 'package:madkrapow_merchant/features/orders/providers/kitchen_providers.dart';
import 'package:mocktail/mocktail.dart';

class _MockRepository extends Mock implements MerchantOrderRepository {}

Future<void> _pump(
  WidgetTester tester, {
  required StaffRole? role,
  String currentStatus = 'delivered',
  String? source = 'counter',
  String? deliveryType = 'self_pickup',
  String? kitchenStatus = 'preparing',
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [staffRoleProvider.overrideWithValue(role)],
      child: MaterialApp(
        home: Scaffold(
          body: CancelOrderButton(
            orderId: 'order-1',
            currentStatus: currentStatus,
            source: source,
            deliveryType: deliveryType,
            kitchenStatus: kitchenStatus,
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('refreshes orders, counts and kitchen after leaving detail', (
    tester,
  ) async {
    final repo = _MockRepository();
    final cancellation = Completer<void>();
    when(
      () => repo.cancelOrder('order-1'),
    ).thenAnswer((_) => cancellation.future);
    when(
      () => repo.fetchOrders(OrderTab.preparing),
    ).thenAnswer((_) async => []);
    when(() => repo.countOrders(OrderTab.preparing)).thenAnswer((_) async => 0);
    when(() => repo.fetchKitchenOrders()).thenAnswer((_) async => []);
    final container = ProviderContainer(
      overrides: [
        staffRoleProvider.overrideWithValue(StaffRole.admin),
        merchantOrderRepositoryProvider.overrideWithValue(repo),
      ],
    );
    addTearDown(container.dispose);
    container.listen(adminOrdersProvider(OrderTab.preparing), (_, _) {});
    container.listen(orderTabCountProvider(OrderTab.preparing), (_, _) {});
    container.listen(kitchenOrderCardsProvider, (_, _) {});
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(
          home: Scaffold(
            body: CancelOrderButton(orderId: 'order-1', currentStatus: 'paid'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Cancel Order'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Yes, Cancel'));
    await tester.pumpAndSettle();
    verify(() => repo.cancelOrder('order-1')).called(1);
    await tester.pumpWidget(const SizedBox.shrink());
    cancellation.complete();
    await tester.pumpAndSettle();
    verify(() => repo.fetchOrders(OrderTab.preparing)).called(2);
    verify(() => repo.countOrders(OrderTab.preparing)).called(2);
    verify(() => repo.fetchKitchenOrders()).called(2);
  });

  testWidgets('shows for an admin on a delivered counter pickup', (
    tester,
  ) async {
    await _pump(tester, role: StaffRole.admin);

    expect(find.text('Cancel Order'), findsOneWidget);
  });

  testWidgets('shows for a manager on a delivered counter pickup', (
    tester,
  ) async {
    await _pump(tester, role: StaffRole.manager);

    expect(find.text('Cancel Order'), findsOneWidget);
  });

  testWidgets('stays hidden for a cashier on a delivered counter pickup', (
    tester,
  ) async {
    await _pump(tester, role: StaffRole.cashier);

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('stays hidden for the kitchen on a delivered counter pickup', (
    tester,
  ) async {
    await _pump(tester, role: StaffRole.kitchen);

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('stays hidden when the role is unknown', (tester) async {
    await _pump(tester, role: null);

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('stays hidden when the pickup has no kitchen state', (
    tester,
  ) async {
    // A legacy delivered pickup was never tracked by the kitchen, so the
    // server does not allow cancelling it through this path.
    await _pump(tester, role: StaffRole.admin, kitchenStatus: null);

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('stays hidden for a delivered web pickup', (tester) async {
    await _pump(
      tester,
      role: StaffRole.admin,
      source: 'web',
      kitchenStatus: 'paid',
    );

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('stays hidden for a delivered counter dine-in', (tester) async {
    await _pump(
      tester,
      role: StaffRole.admin,
      deliveryType: 'dine_in',
      kitchenStatus: 'paid',
    );

    expect(find.text('Cancel Order'), findsNothing);
  });

  testWidgets('still shows for a cashier on an ordinary cancellable order', (
    tester,
  ) async {
    await _pump(
      tester,
      role: StaffRole.cashier,
      currentStatus: 'paid',
      source: 'web',
      deliveryType: 'delivery',
      kitchenStatus: null,
    );

    expect(find.text('Cancel Order'), findsOneWidget);
  });
}
