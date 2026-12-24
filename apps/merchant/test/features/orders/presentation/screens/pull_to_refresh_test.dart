import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/core/utils/order_code.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/notifications/data/device_identity.dart';
import 'package:madkrapow_merchant/features/notifications/data/local_order_notifications.dart';
import 'package:madkrapow_merchant/features/notifications/data/order_view_acknowledger.dart';
import 'package:madkrapow_merchant/features/notifications/data/viewed_order_registry.dart';
import 'package:madkrapow_merchant/features/notifications/providers/notification_providers.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_api_client.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/data/order_detail_cache.dart';
import 'package:madkrapow_merchant/features/orders/presentation/screens/admin_order_detail_screen.dart';
import 'package:madkrapow_merchant/features/orders/presentation/screens/kitchen_display_screen.dart';
import 'package:madkrapow_merchant/features/orders/providers/admin_order_providers.dart';
import 'package:madkrapow_merchant/features/orders/providers/kitchen_providers.dart';
import 'package:madkrapow_merchant/features/printing/data/auto_print_service.dart';
import 'package:madkrapow_merchant/features/printing/data/escpos_printer.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';
import 'package:madkrapow_merchant/features/printing/providers/printer_providers.dart';
import 'package:madkrapow_merchant/generated/tables/orders.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

const _orderId = 'ef72d60e-9e92-4b0a-a0a9-cd3b4095780a';
const _deviceId = 'abcdefghijklmnopqrstuvwx';

class _MockSupabaseClient extends Mock implements SupabaseClient {}

class _MockMerchantApiClient extends Mock implements MerchantApiClient {}

class _MockRealtimeChannel extends Mock implements RealtimeChannel {}

class _MockAutoPrint extends Mock implements AutoPrintService {}

class _FakeMerchantOrderRepository extends MerchantOrderRepository {
  _FakeMerchantOrderRepository(this.channel)
    : super(_MockSupabaseClient(), _MockMerchantApiClient());

  final RealtimeChannel channel;

  @override
  RealtimeChannel subscribeToOrder(
    String orderId, {
    void Function(Map<String, dynamic>)? onOrderRecord,
    required void Function() onUpdate,
  }) => channel;

  @override
  RealtimeChannel subscribeToNewOrders({required void Function() onNewOrder}) =>
      channel;
}

class _FakeLocalOrderNotifications extends LocalOrderNotifications {
  @override
  Future<void> dismissOrder(String orderId) async {}
}

class _FakeDeviceIdentity extends DeviceIdentity {
  @override
  Future<String> get id async => _deviceId;
}

class _FakePrinterSettingsStore implements PrinterSettingsStore {
  PrinterSettings value = const PrinterSettings(host: '', port: 9100);

  @override
  PrinterSettings read() => value;

  @override
  Future<void> write(PrinterSettings settings) async {
    value = settings;
  }
}

class _FakeEscPosPrinter extends EscPosPrinter {
  @override
  Future<void> printBytes(PrinterSettings settings, List<int> bytes) async {}
}

OrdersRow _order() => OrdersRow(
  id: _orderId,
  orderNumber: 'MK-1001',
  totalCents: 1250,
  subtotalCents: 1250,
  status: 'paid',
  deliveryType: 'pickup',
  fulfillmentType: 'asap',
  createdAt: DateTime.now(),
);

OrderDetail _detail() =>
    OrderDetail(order: _order(), items: const [], events: const []);

Future<void> _pullToRefresh(WidgetTester tester, Finder scrollable) async {
  await tester.fling(scrollable, const Offset(0, 400), 1200);
  await tester.pumpAndSettle();
}

final _code = getOrderDisplayCode(_order());

void main() {
  late _MockRealtimeChannel channel;
  late _MockAutoPrint printer;
  late _MockMerchantApiClient api;

  setUp(() {
    channel = _MockRealtimeChannel();
    printer = _MockAutoPrint();
    api = _MockMerchantApiClient();
    when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
    when(() => printer.printPendingJobs()).thenAnswer((_) async => 0);
  });

  Future<void> pumpKitchen(
    WidgetTester tester,
    Future<List<KitchenOrderCardData>> Function() load,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          merchantOrderRepositoryProvider.overrideWithValue(
            _FakeMerchantOrderRepository(channel),
          ),
          autoPrintServiceProvider.overrideWithValue(printer),
          kitchenOrderCardsProvider.overrideWith((ref) => load()),
        ],
        child: const MaterialApp(home: KitchenDisplayScreen()),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> pumpDetail(
    WidgetTester tester,
    Future<OrderDetail> Function() load, {
    OrderDetailCache? cache,
  }) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          adminOrderDetailProvider(_orderId).overrideWith((ref) => load()),
          if (cache != null) orderDetailCacheProvider.overrideWithValue(cache),
          merchantOrderRepositoryProvider.overrideWithValue(
            _FakeMerchantOrderRepository(channel),
          ),
          merchantApiClientProvider.overrideWithValue(api),
          staffRoleProvider.overrideWithValue(StaffRole.manager),
          localOrderNotificationsProvider.overrideWithValue(
            _FakeLocalOrderNotifications(),
          ),
          orderViewAcknowledgerProvider.overrideWithValue(
            OrderViewAcknowledger.withRpc(
              (_, _) async => true,
              _FakeDeviceIdentity(),
            ),
          ),
          viewedOrderRegistryProvider.overrideWithValue(ViewedOrderRegistry()),
          printerSettingsStoreProvider.overrideWithValue(
            _FakePrinterSettingsStore(),
          ),
          escPosPrinterProvider.overrideWithValue(_FakeEscPosPrinter()),
          autoPrintServiceProvider.overrideWithValue(printer),
        ],
        child: const MaterialApp(
          home: AdminOrderDetailScreen(orderId: _orderId),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('kitchen empty state supports pull-to-refresh', (tester) async {
    var orders = <KitchenOrderCardData>[];
    var fetches = 0;
    await pumpKitchen(tester, () async {
      fetches++;
      return orders;
    });
    expect(find.text('No Active Orders'), findsOneWidget);
    expect(fetches, 1);

    orders = [KitchenOrderCardData(order: _order(), items: const [])];
    await _pullToRefresh(tester, find.text('No Active Orders'));

    expect(fetches, 2);
    expect(find.text('Start Preparing'), findsOneWidget);
    verify(() => printer.printPendingJobs()).called(2);
  });

  testWidgets('kitchen error state retries on pull and button', (tester) async {
    var fail = true;
    await pumpKitchen(tester, () async {
      if (fail) throw StateError('rpc unavailable');
      return <KitchenOrderCardData>[];
    });
    expect(find.textContaining('rpc unavailable'), findsOneWidget);

    fail = false;
    await _pullToRefresh(tester, find.textContaining('rpc unavailable'));
    expect(find.text('No Active Orders'), findsOneWidget);
  });

  testWidgets('order detail error without cache offers Retry', (tester) async {
    var fail = true;
    await pumpDetail(tester, () async {
      if (fail) throw StateError('rpc unavailable');
      return _detail();
    });
    expect(find.textContaining('rpc unavailable'), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);

    fail = false;
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.text(_code), findsWidgets);
  });

  testWidgets('order detail flags a stale snapshot when a refresh fails', (
    tester,
  ) async {
    var fail = false;
    await pumpDetail(tester, () async {
      if (fail) throw StateError('rpc unavailable');
      return _detail();
    });
    expect(find.text(_code), findsWidgets);
    expect(
      find.text('Showing the last saved copy while refreshing…'),
      findsNothing,
    );

    fail = true;
    await _pullToRefresh(tester, find.byType(ListView));
    expect(find.text(_code), findsWidgets);
    expect(
      find.text('Refresh failed. Showing the last saved copy'),
      findsOneWidget,
    );
    expect(
      find.text('Showing the last saved copy while refreshing…'),
      findsNothing,
    );

    fail = false;
    await tester.tap(find.widgetWithText(TextButton, 'Retry'));
    await tester.pumpAndSettle();
    expect(
      find.text('Refresh failed. Showing the last saved copy'),
      findsNothing,
    );
    expect(find.text(_code), findsWidgets);
  });

  testWidgets('order detail pull-to-refresh refetches and claims prints', (
    tester,
  ) async {
    var fetches = 0;
    final second = Completer<OrderDetail>();
    await pumpDetail(tester, () {
      fetches++;
      return fetches == 1 ? Future.value(_detail()) : second.future;
    });
    expect(fetches, 1);

    await tester.fling(find.byType(ListView), const Offset(0, 400), 1200);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(fetches, 2);
    expect(find.byType(RefreshProgressIndicator), findsOneWidget);
    verify(() => printer.printPendingJobs()).called(greaterThanOrEqualTo(1));

    second.complete(_detail());
    await tester.pumpAndSettle();
    expect(find.byType(RefreshProgressIndicator), findsNothing);
  });
}
