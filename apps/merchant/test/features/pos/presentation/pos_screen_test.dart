import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_api_client.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_access.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_lease.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_service.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_store.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';
import 'package:madkrapow_merchant/features/printing/providers/printer_providers.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_repository.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_models.dart';
import 'package:madkrapow_merchant/features/pos/presentation/screens/pos_screen.dart';
import 'package:madkrapow_merchant/features/pos/presentation/widgets/pos_sale_panel.dart';
import 'package:madkrapow_merchant/features/pos/providers/pos_providers.dart';
import 'package:madkrapow_merchant/features/pos/providers/offline_pos_providers.dart';

import '../../../support/appearance_matrix.dart';

Future<List<int>> _hashPosPin({
  required String pin,
  required List<int> salt,
  required int iterations,
}) async => derivePosPinHash(pin: pin, salt: salt, iterations: iterations);

class _FixturePosStore extends OfflinePosStore {
  _FixturePosStore() : super('widget-fixture');
  final data = <String, OfflinePosSale>{};

  @override
  Future<List<OfflinePosSale>> list() async => data.values.toList();

  @override
  Future<OfflinePosSale?> get(String id) async => data[id];

  @override
  Future<void> put(OfflinePosSale sale) async {
    data[sale.id] = sale;
  }
}

class _EnabledPrinter extends Fake implements PrinterSettingsStore {
  @override
  PrinterSettings read() =>
      const PrinterSettings(host: 'printer.fixture.test', port: 9100);
}

const _table = RestaurantTable(
  id: 't1',
  label: 'T1',
  zone: null,
  seats: 4,
  isActive: true,
  sortOrder: 0,
);

const _item = PosMenuItem(
  id: 'm1',
  name: 'Dish',
  description: null,
  imageUrl: null,
  priceCents: 1250,
  isAvailable: true,
  categoryId: 'c1',
  sortOrder: 0,
);

const _itemRaised = PosMenuItem(
  id: 'm1',
  name: 'Dish',
  description: null,
  imageUrl: null,
  priceCents: 1500,
  isAvailable: true,
  categoryId: 'c1',
  sortOrder: 0,
);

class _PendingOrderRepository extends Fake implements PosRepository {
  final pending = Completer<PosCreateOrderResult>();

  @override
  Future<PosCreateOrderResult> createOrder({
    required List<Map<String, dynamic>> items,
    required PosOrderType orderType,
    required PosPaymentMethod paymentMethod,
    String? tableId,
    int? pax,
    String? customerName,
    String? orderNotes,
    bool includeCutlery = false,
  }) => pending.future;
}

class _FailingOrderRepository extends Fake implements PosRepository {
  int calls = 0;

  @override
  Future<PosCreateOrderResult> createOrder({
    required List<Map<String, dynamic>> items,
    required PosOrderType orderType,
    required PosPaymentMethod paymentMethod,
    String? tableId,
    int? pax,
    String? customerName,
    String? orderNotes,
    bool includeCutlery = false,
  }) async {
    calls++;
    throw const PosApiException(message: 'Server error', statusCode: 500);
  }
}

class _SuccessfulOrderRepository extends Fake implements PosRepository {
  _SuccessfulOrderRepository({this.orderStatus});

  final String? orderStatus;
  bool? lastIncludeCutlery;
  String? lastOrderNotes;
  List<Map<String, dynamic>>? lastItems;

  @override
  Future<PosCreateOrderResult> createOrder({
    required List<Map<String, dynamic>> items,
    required PosOrderType orderType,
    required PosPaymentMethod paymentMethod,
    String? tableId,
    int? pax,
    String? customerName,
    String? orderNotes,
    bool includeCutlery = false,
  }) async {
    lastIncludeCutlery = includeCutlery;
    lastOrderNotes = orderNotes;
    lastItems = items;
    return PosCreateOrderResult(
      orderId: 'o1',
      orderNumber: 'MK-1',
      displayCode: 'MK-1',
      totalCents: 1250,
      status: 'paid',
      tableLabel: null,
      pax: null,
      orderStatus: orderStatus,
    );
  }
}

class _ClosingRepository extends Fake implements PosRepository {
  @override
  Future<PosCloseResult> closeTable(
    String tableId,
    List<String> orderIds,
  ) async => const PosCloseResult(success: true, closed: 1);
}

/// Spy for the repository call the refresh path makes before re-reading; tests
/// that only override the menu/board providers still need a repository.
class _SpyPosRepository extends Fake implements PosRepository {
  int invalidations = 0;

  @override
  void invalidateMenuCache() => invalidations++;
}

PosOpenOrder _paidDineIn({bool claimedByDiner = false}) {
  return PosOpenOrder(
    id: 'o1',
    displayCode: 'MK-1',
    status: 'paid',
    totalCents: 1250,
    createdAt: DateTime(2026, 10, 28, 12),
    customerName: null,
    pax: 2,
    tableId: 't1',
    tableLabel: 'T1',
    deliveryType: 'dine_in',
    source: 'counter',
    items: const [],
    paymentClaimedByDiner: claimedByDiner,
  );
}

void main() {
  testUITheme(
    'cash pickup is saved and printed in the POS while the WAN is down',
    (tester) async {
      tester.view.physicalSize = const Size(1200, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final store = _FixturePosStore();
      final localPrints = <List<int>>[];
      final service = OfflinePosService(
        store: store,
        staffId: 'uuid-staff-fixture',
        createId: () => '109b10cc-426b-4391-b350-657dd6e7730f',
        isCurrentSession: () => true,
        sendSale: (_) async => throw const SocketException('test WAN is down'),
        sendPrint: (bytes) async => localPrints.add(bytes),
      );
      final container = ProviderContainer(
        overrides: [
          offlinePosServiceProvider.overrideWith((ref) => service),
          offlinePosConnectivityProvider.overrideWith(
            (ref) => Stream.value(false),
          ),
          printerSettingsStoreProvider.overrideWithValue(_EnabledPrinter()),
          staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
          posRepositoryProvider.overrideWith((ref) => _SpyPosRepository()),
          posRealtimeWatcherProvider.overrideWith((ref) {}),
          posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
          posBoardProvider.overrideWith(
            (ref) async => const PosBoardData(tables: [], openOrders: []),
          ),
          posMenuProvider.overrideWith(
            (ref) async => const PosMenuData(
              categories: [],
              menuItems: [_item],
              modifierGroupsByItem: {},
              offlineSnapshot: true,
              completeModifierSnapshot: true,
            ),
          ),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: merchantFixtureTheme,
            home: const PosScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      // The app already loaded its menu snapshot; cashier can open the usual POS
      // charge sheet with Wi-Fi to the printer but no Internet to the server.
      container.read(posSaleProvider.notifier)
        ..setOrderType(PosOrderType.takeAway)
        ..setCustomerName('Fixture')
        ..addItem(_item, notes: 'Dish only note');
      await tester.pump();
      final orderNotesField = find.byKey(const Key('pos-order-notes'));
      await tester.enterText(orderNotesField, '  Pack separately  ');
      await tester.tap(find.text('Charge RM 12.50'));
      await tester.pumpAndSettle();
      expect(store.data.values.single.state, OfflineSaleState.awaitingCash);
      expect(store.data.values.single.body['notes'], 'Pack separately');
      expect(find.text('Pack separately'), findsOneWidget);
      expect(localPrints, isEmpty);

      await tester.tap(find.text('Cash received'));
      await tester.pumpAndSettle();
      expect(store.data.values.single.state, OfflineSaleState.pending);
      expect(container.read(posSaleProvider).cart, isEmpty);
      expect(localPrints, hasLength(2));
      for (final slip in localPrints) {
        expect(
          ascii.decode(slip),
          contains('Special instructions:\nPack separately'),
        );
        expect(ascii.decode(slip), contains('Note: Dish only note'));
      }
      expect(
        tester.widget<TextField>(orderNotesField).controller!.text,
        isEmpty,
      );
      expect(find.textContaining('1 pending or needs review'), findsOneWidget);
      await tester.tap(find.byTooltip('Pending sales'));
      await tester.pumpAndSettle();
      expect(find.text('Cash saved locally · awaiting sync'), findsOneWidget);
      expect(find.text('Pack separately'), findsOneWidget);
    },
  );

  for (final edit in ['unchanged', 'edited', 'reverted', 'replaced']) {
    testUITheme('recovered payment handles a $edit sale draft', (tester) async {
      final store = _FixturePosStore();
      final service = OfflinePosService(
        store: store,
        staffId: 'cashier',
        createId: () => '109b10cc-426b-4391-b350-657dd6e7730f',
        isCurrentSession: () => true,
        sendSale: (_) async => throw const SocketException('Test offline'),
        sendPrint: (_) async {},
      );
      final container = await _pumpTakeAwaySale(
        tester,
        _SpyPosRepository(),
        service: service,
      );
      final notes = find.byKey(const Key('pos-order-notes'));
      await tester.enterText(notes, 'Original instructions');
      await tester.tap(find.text('Charge RM 12.50'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();

      if (edit == 'replaced') {
        final messenger = ScaffoldMessenger.of(
          tester.element(find.byType(PosScreen)),
        );
        messenger.removeCurrentSnackBar();
        await tester.pumpAndSettle();
        await tester.tap(find.text('Clear'));
        await tester.pump();
        container.read(posSaleProvider.notifier)
          ..setCustomerName('Another customer')
          ..addItem(_item);
        await tester.pump();
        await tester.enterText(notes, 'Different new sale');
      } else if (edit == 'edited' || edit == 'reverted') {
        await tester.enterText(notes, 'Edited instructions');
        if (edit == 'reverted') {
          await tester.enterText(notes, 'Original instructions');
        }
      }
      await tester.tap(find.byTooltip('Pending sales'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cash was collected'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Record received payment'));
      await tester.pumpAndSettle();

      final saved = store.data.values.single;
      expect(saved.state, OfflineSaleState.pending);
      expect(saved.body['notes'], 'Original instructions');
      final expectedNotes = switch (edit) {
        'edited' => 'Edited instructions',
        'reverted' => 'Original instructions',
        'replaced' => 'Different new sale',
        _ => '',
      };
      final active = container.read(posSaleProvider);
      expect(active.orderNotes, expectedNotes);
      expect(active.cart, edit == 'unchanged' ? isEmpty : hasLength(1));
      await tester.tap(find.byTooltip('Close'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(notes).controller!.text, expectedNotes);
    });
  }

  testUITheme(
    'starting a table order asks before discarding an existing sale',
    (tester) async {
      tester.view.physicalSize = const Size(1200, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final container = ProviderContainer(
        overrides: [
          offlinePosServiceProvider.overrideWith((ref) => null),
          staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
          posRealtimeWatcherProvider.overrideWith((ref) {}),
          posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
          posBoardProvider.overrideWith(
            (ref) async => const PosBoardData(tables: [_table], openOrders: []),
          ),
          posMenuProvider.overrideWith(
            (ref) async => const PosMenuData(
              categories: [],
              menuItems: [],
              modifierGroupsByItem: {},
            ),
          ),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: merchantFixtureTheme,
            home: const PosScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      container.read(posSaleProvider.notifier)
        ..setOrderType(PosOrderType.takeAway)
        ..setCustomerName('Aina')
        ..addItem(_item);
      await tester.pump();

      await tester.tap(find.text('Tables'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('New order'));
      await tester.pumpAndSettle();

      expect(find.byType(AlertDialog), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(container.read(posSaleProvider).cart, hasLength(1));
      expect(container.read(posSaleProvider).customerName, 'Aina');

      await tester.tap(find.text('New order'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Discard and continue'));
      await tester.pumpAndSettle();
      final sale = container.read(posSaleProvider);
      expect(sale.cart, isEmpty);
      expect(sale.selectedTableId, 't1');
      expect(sale.orderType, PosOrderType.dineIn);
    },
  );

  testUITheme('resume queues a refresh if another refresh is running', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    const menu = PosMenuData(
      categories: [],
      menuItems: [],
      modifierGroupsByItem: {},
    );
    const board = PosBoardData(tables: [_table], openOrders: []);
    final menuPending = Completer<PosMenuData>();
    final boardPending = Completer<PosBoardData>();
    var menuCalls = 0;
    var boardCalls = 0;
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => _SpyPosRepository()),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuProvider.overrideWith((ref) {
          menuCalls++;
          return menuCalls == 2 ? menuPending.future : Future.value(menu);
        }),
        posBoardProvider.overrideWith((ref) {
          boardCalls++;
          return boardCalls == 2 ? boardPending.future : Future.value(board);
        }),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Refresh'));
    await tester.pump();
    expect(boardCalls, 2);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    boardPending.complete(board);
    menuPending.complete(menu);
    await tester.pump();
    await tester.pump();
    expect(boardCalls, 3);
    expect(menuCalls, 3);
  });

  testUITheme('a sale error and payment stay reachable above the keyboard', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..setOrderType(PosOrderType.takeAway)
      ..setCustomerName('Aina')
      ..addItem(_item)
      ..setSubmitError(
        'Could not confirm the order. Check Orders before retrying.',
      );
    await tester.pump();
    await tester.tap(find.text('Review 1 item'));
    await tester.pumpAndSettle();
    tester.view.viewInsets = const FakeViewPadding(bottom: 350);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.drag(find.byType(PosSalePanel), const Offset(0, -1000));
    await tester.pumpAndSettle();
    expect(
      tester.getBottomRight(find.text('Charge RM 12.50')).dy,
      lessThanOrEqualTo(290),
    );
    expect(tester.takeException(), isNull);
  });

  testUITheme('the sale sheet handle resizes between half and full height', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..setOrderType(PosOrderType.takeAway)
      ..addItem(_item);
    await tester.pump();

    await tester.tap(find.text('Review 1 item'));
    await tester.pumpAndSettle();
    final handle = find.byKey(const Key('pos-sale-sheet-handle'));
    expect(handle, findsOneWidget);
    final initialHeight = tester.getSize(find.byType(PosSalePanel)).height;
    expect(initialHeight, closeTo(1200 * 0.85 - 48, 0.1));

    await tester.tap(handle);
    await tester.pumpAndSettle();
    await tester.tap(handle);
    await tester.pumpAndSettle();
    final halfHeight = tester.getSize(find.byType(PosSalePanel)).height;
    expect(halfHeight, closeTo(1200 * 0.5 - 48, 0.1));

    await tester.drag(handle, const Offset(0, -1000));
    await tester.pumpAndSettle();
    final fullHeight = tester.getSize(find.byType(PosSalePanel)).height;
    expect(fullHeight, closeTo(1200 - 48, 0.1));

    await tester.drag(handle, const Offset(0, 200));
    await tester.pumpAndSettle();
    expect(find.byType(PosSalePanel), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testUITheme('a previous cashier response cannot clear the new sale', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = _PendingOrderRepository();
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => repository),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    Widget app(String session, Widget child) => UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        theme: merchantFixtureTheme,
        key: ValueKey(session),
        home: child,
      ),
    );
    await tester.pumpWidget(app('first', const PosScreen()));
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();
    await tester.tap(find.text('Charge RM 12.50'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cash received'));
    await tester.pump();

    await tester.pumpWidget(app('signed-out', const Scaffold()));
    await tester.pumpWidget(app('second', const PosScreen()));
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item)
      ..setSubmitting(true);
    await tester.pump();
    repository.pending.complete(
      const PosCreateOrderResult(
        orderId: 'o1',
        orderNumber: 'MK-1',
        displayCode: 'MK-1',
        totalCents: 1250,
        status: 'paid',
        tableLabel: 'T1',
        pax: 2,
      ),
    );
    await tester.pump();
    await tester.pump();

    expect(container.read(posSaleProvider).cart, hasLength(1));
    expect(container.read(posSaleProvider).submitting, isTrue);
  });

  testUITheme('a server failure prompts for an order check after reopening', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = _FailingOrderRepository();
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => repository),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();

    await tester.tap(find.text('Charge RM 12.50'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cash received'));
    await tester.pumpAndSettle();
    expect(repository.calls, 1);
    expect(container.read(posSaleProvider).outcomeUncertain, isTrue);

    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Charge RM 12.50'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cash received'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Check orders first'), findsOneWidget);
    expect(repository.calls, 1);
  });

  testUITheme('clearing the sale keeps the duplicate-order guard', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = _FailingOrderRepository();
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => repository),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();

    await tester.tap(find.text('Charge RM 12.50'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cash received'));
    await tester.pumpAndSettle();
    expect(container.read(posSaleProvider).outcomeUncertain, isTrue);

    // Close the pay sheet, Clear the sale, and ring the same cart again.
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Clear'));
    await tester.pump();
    container.read(posSaleProvider.notifier).addItem(_item);
    await tester.pump();

    await tester.tap(find.text('Charge RM 12.50'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cash received'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.text('Check orders first'), findsOneWidget);
    expect(repository.calls, 1);
  });

  testUITheme('a menu price change updates the sale and requires review', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    var menuCalls = 0;
    final repository = _SpyPosRepository();
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => repository),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith((ref) {
          menuCalls++;
          return PosMenuData(
            categories: const [],
            menuItems: [menuCalls == 1 ? _item : _itemRaised],
            modifierGroupsByItem: const {},
          );
        }),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();
    expect(find.text('Charge RM 12.50'), findsOneWidget);

    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();

    // The refresh must drop the cached menu payload before re-reading, or the
    // sale keeps the stale price this test is about.
    expect(repository.invalidations, greaterThanOrEqualTo(1));
    expect(find.text('Charge RM 15.00'), findsOneWidget);
    expect(find.textContaining('Review the updated total'), findsOneWidget);

    await tester.tap(find.text('Charge RM 15.00'));
    await tester.pumpAndSettle();
    expect(find.text('Review the updated sale'), findsOneWidget);

    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.widgetWithText(FilledButton, 'Charge RM 15.00'),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Collect cash'), findsOneWidget);
  });

  testUITheme('a deactivated table is cleared from the sale on refresh', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    var boardCalls = 0;
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => _SpyPosRepository()),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith((ref) {
          boardCalls++;
          return Future.value(
            boardCalls == 1
                ? const PosBoardData(tables: [_table], openOrders: [])
                : const PosBoardData(tables: [], openOrders: []),
          );
        }),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [_item],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();

    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();

    expect(container.read(posSaleProvider).selectedTableId, isNull);
    expect(find.textContaining('no longer active'), findsOneWidget);
  });

  testUITheme('closing the selected table clears its unsent sale', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = _ClosingRepository();
    final container = ProviderContainer(
      overrides: [
        offlinePosServiceProvider.overrideWith((ref) => null),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => repository),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => PosBoardData(
            tables: const [_table],
            openOrders: [_paidDineIn(claimedByDiner: true)],
          ),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [_item],
            modifierGroupsByItem: {},
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    container.read(posSaleProvider.notifier)
      ..selectTable('t1')
      ..addItem(_item);
    await tester.pump();

    await tester.tap(find.text('Tables'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Close table'));
    await tester.pumpAndSettle();

    expect(find.textContaining('unsent sale'), findsOneWidget);
    expect(find.textContaining('Verify the bank transfer'), findsOneWidget);

    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.widgetWithText(FilledButton, 'Close table'),
      ),
    );
    await tester.pumpAndSettle();

    expect(container.read(posSaleProvider).cart, isEmpty);
    expect(container.read(posSaleProvider).selectedTableId, isNull);
  });

  testUITheme('closing a table warns before clearing a notes-only draft', (
    tester,
  ) async {
    final container = await _pumpTakeAwaySale(
      tester,
      _ClosingRepository(),
      board: PosBoardData(tables: const [_table], openOrders: [_paidDineIn()]),
    );
    container.read(posSaleProvider.notifier)
      ..resetSale()
      ..setOrderType(PosOrderType.dineIn)
      ..selectTable('t1');
    await tester.pump();
    final notes = find.byKey(const Key('pos-order-notes'));
    await tester.enterText(notes, 'Keep this instruction');
    await tester.tap(find.text('Tables'));
    await tester.pumpAndSettle();
    final close = find.widgetWithText(FilledButton, 'Close table');

    await tester.tap(close);
    await tester.pumpAndSettle();
    expect(find.textContaining('unsent special instructions'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(container.read(posSaleProvider).cart, isEmpty);
    expect(container.read(posSaleProvider).orderNotes, 'Keep this instruction');

    await tester.tap(close);
    await tester.pumpAndSettle();
    await tester.tap(
      find.descendant(of: find.byType(AlertDialog), matching: close),
    );
    await tester.pumpAndSettle();
    expect(container.read(posSaleProvider).selectedTableId, isNull);
    expect(container.read(posSaleProvider).orderNotes, isEmpty);
    await tester.tap(find.text('Sale'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(notes).controller!.text, isEmpty);
  });

  testUITheme('a take-away completed at payment reads as completed', (
    tester,
  ) async {
    await _pumpTakeAwaySale(
      tester,
      _SuccessfulOrderRepository(orderStatus: 'delivered'),
    );

    await _submitCashSale(tester);

    expect(find.textContaining('Order MK-1 paid'), findsOneWidget);
    expect(find.textContaining('· completed'), findsOneWidget);
  });

  testUITheme('an ordinary paid take-away keeps the plain paid message', (
    tester,
  ) async {
    await _pumpTakeAwaySale(tester, _SuccessfulOrderRepository());

    await _submitCashSale(tester);

    expect(find.textContaining('Order MK-1 paid'), findsOneWidget);
    expect(find.textContaining('· completed'), findsNothing);
  });

  testUITheme('a cutlery opt-in reaches the create request', (tester) async {
    final repository = _SuccessfulOrderRepository();
    final container = await _pumpTakeAwaySale(tester, repository);

    container.read(posSaleProvider.notifier).setIncludeCutlery(true);
    await tester.pump();

    await _submitCashSale(tester);

    expect(repository.lastIncludeCutlery, isTrue);
  });

  testUITheme(
    'dine-in order instructions reach checkout and do not carry over',
    (tester) async {
      final repository = _SuccessfulOrderRepository();
      final container = await _pumpTakeAwaySale(tester, repository);
      container.read(posSaleProvider.notifier)
        ..setOrderType(PosOrderType.dineIn)
        ..selectTable('t1');
      await tester.pump();
      final notes = find.byKey(const Key('pos-order-notes'));
      await tester.ensureVisible(notes);
      await tester.enterText(notes, 'Serve together');
      await _submitCashSale(tester);
      expect(repository.lastOrderNotes, 'Serve together');
      expect(tester.widget<TextField>(notes).controller!.text, isEmpty);
      ScaffoldMessenger.of(
        tester.element(find.byType(PosScreen)),
      ).removeCurrentSnackBar();
      await tester.pumpAndSettle();

      container
          .read(posSaleProvider.notifier)
          .addItem(_item, notes: 'No spoon');
      await tester.pump();
      await _submitCashSale(tester);
      expect(repository.lastOrderNotes, isEmpty);
      expect(repository.lastItems!.single['notes'], 'No spoon');
    },
  );

  testUITheme('cutlery stays off when the cashier does not opt in', (
    tester,
  ) async {
    final repository = _SuccessfulOrderRepository();
    await _pumpTakeAwaySale(tester, repository);

    await _submitCashSale(tester);

    expect(repository.lastIncludeCutlery, isFalse);
  });

  testUITheme(
    'offline POS lease locks the sale screen until the local PIN unlocks it',
    (tester) async {
      tester.view.physicalSize = const Size(1200, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      SharedPreferences.setMockInitialValues({});
      final clock = DateTime.utc(2026, 12, 13, 10);
      const scope = 'widget-lease-screen';

      final online = PosOfflineLeaseController(
        scope: scope,
        staffId: 'cashier-1',
        role: StaffRole.cashier,
        verify: () async => PosOfflineVerifyResult.verified,
        isOnline: () async => true,
        prefsLoader: SharedPreferences.getInstance,
        clock: () => clock,
        hashPin: _hashPosPin,
      );
      await online.initialize();
      expect(await online.setPin('1234'), PosOfflinePinSetupResult.saved);

      final offline = PosOfflineLeaseController(
        scope: scope,
        staffId: 'cashier-1',
        role: StaffRole.cashier,
        verify: () async => PosOfflineVerifyResult.unreachable,
        isOnline: () async => false,
        prefsLoader: SharedPreferences.getInstance,
        clock: () => clock,
        hashPin: _hashPosPin,
      );
      await offline.initialize();
      expect(offline.locked, isTrue);

      final store = _FixturePosStore();
      final service = OfflinePosService(
        store: store,
        staffId: 'cashier-1',
        createId: () => '109b10cc-426b-4391-b350-657dd6e7730f',
        isCurrentSession: () => true,
        sendSale: (_) async => throw const SocketException('offline'),
        sendPrint: (_) async {},
        canRecordOfflineSale: () => offline.canOperate,
        offlineLeaseChecking: () => offline.checking || offline.verifying,
        offlineLeaseListenable: offline,
      );
      final container = ProviderContainer(
        overrides: [
          posOfflineLeaseProvider.overrideWith((ref) => offline),
          offlinePosServiceProvider.overrideWith((ref) => service),
          offlinePosConnectivityProvider.overrideWith(
            (ref) => Stream.value(false),
          ),
          printerSettingsStoreProvider.overrideWithValue(_EnabledPrinter()),
          staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
          posRepositoryProvider.overrideWith((ref) => _SpyPosRepository()),
          posRealtimeWatcherProvider.overrideWith((ref) {}),
          posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
          posBoardProvider.overrideWith(
            (ref) async => const PosBoardData(tables: [_table], openOrders: []),
          ),
          posMenuProvider.overrideWith(
            (ref) async => const PosMenuData(
              categories: [],
              menuItems: [_item],
              modifierGroupsByItem: {},
              offlineSnapshot: true,
            ),
          ),
        ],
      );
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: merchantFixtureTheme,
            home: const PosScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('POS is locked'), findsOneWidget);
      expect(find.byType(PosSalePanel), findsNothing);
      expect(find.byTooltip('Pending sales'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('pos-offline-pin-field')),
        findsOneWidget,
      );

      await tester.enterText(
        find.byKey(const ValueKey('pos-offline-pin-field')),
        '0000',
      );
      await tester.tap(find.byKey(const ValueKey('pos-offline-unlock-button')));
      await tester.pump(const Duration(milliseconds: 60));
      await tester.pumpAndSettle();
      expect(find.text('Incorrect PIN. 4 attempts remaining.'), findsOneWidget);
      expect(find.byType(PosSalePanel), findsNothing);

      await tester.enterText(
        find.byKey(const ValueKey('pos-offline-pin-field')),
        '1234',
      );
      await tester.tap(find.byKey(const ValueKey('pos-offline-unlock-button')));
      await tester.pump(const Duration(milliseconds: 60));
      await tester.pumpAndSettle();

      expect(offline.canOperate, isTrue);
      expect(find.text('POS is locked'), findsNothing);
      expect(find.byType(PosSalePanel), findsOneWidget);

      container.read(posSaleProvider.notifier)
        ..setOrderType(PosOrderType.takeAway)
        ..setCustomerName('Aina')
        ..addItem(_item);
      await tester.pump();
      expect(find.text('Charge RM 12.50'), findsOneWidget);
      await _submitCashSale(tester);
      expect(store.data.values.single.state, OfflineSaleState.pending);
      expect(store.data.values.single.body['customer_name'], 'Aina');

      await tester.pumpWidget(const SizedBox());
      container.dispose();
      online.dispose();
    },
  );

  testUITheme('POS toolbar sets an offline PIN while verified online', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    SharedPreferences.setMockInitialValues({});
    final clock = DateTime.utc(2026, 12, 13, 10);

    final controller = PosOfflineLeaseController(
      scope: 'widget-pin-screen',
      staffId: 'cashier-2',
      role: StaffRole.cashier,
      verify: () async => PosOfflineVerifyResult.verified,
      isOnline: () async => true,
      prefsLoader: SharedPreferences.getInstance,
      clock: () => clock,
      hashPin: _hashPosPin,
    );
    await controller.initialize();
    expect(controller.canOperate, isTrue);
    expect(controller.pinConfigured, isFalse);

    final service = OfflinePosService(
      store: _FixturePosStore(),
      staffId: 'cashier-2',
      createId: () => '109b10cc-426b-4391-b350-657dd6e7730f',
      isCurrentSession: () => true,
      sendSale: (_) async => throw const SocketException('offline'),
      sendPrint: (_) async {},
      canRecordOfflineSale: () => controller.canOperate,
      offlineLeaseChecking: () => controller.checking || controller.verifying,
      offlineLeaseListenable: controller,
    );
    final container = ProviderContainer(
      overrides: [
        posOfflineLeaseProvider.overrideWith((ref) => controller),
        offlinePosServiceProvider.overrideWith((ref) => service),
        offlinePosConnectivityProvider.overrideWith(
          (ref) => Stream.value(false),
        ),
        printerSettingsStoreProvider.overrideWithValue(_EnabledPrinter()),
        staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
        posRepositoryProvider.overrideWith((ref) => _SpyPosRepository()),
        posRealtimeWatcherProvider.overrideWith((ref) {}),
        posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
        posBoardProvider.overrideWith(
          (ref) async => const PosBoardData(tables: [_table], openOrders: []),
        ),
        posMenuProvider.overrideWith(
          (ref) async => const PosMenuData(
            categories: [],
            menuItems: [_item],
            modifierGroupsByItem: {},
            offlineSnapshot: true,
          ),
        ),
      ],
    );
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: const PosScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(PosSalePanel), findsOneWidget);
    await tester.tap(find.byTooltip('Set offline PIN'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    expect(find.text('Set offline PIN'), findsOneWidget);

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '2468',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '2468',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();

    expect(find.byType(AlertDialog), findsNothing);
    expect(controller.pinConfigured, isTrue);
    expect(find.byTooltip('Change offline PIN'), findsOneWidget);
    expect(find.text('Offline PIN saved.'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    container.dispose();
  });
}

Future<ProviderContainer> _pumpTakeAwaySale(
  WidgetTester tester,
  PosRepository repository, {
  OfflinePosService? service,
  PosBoardData board = const PosBoardData(tables: [_table], openOrders: []),
}) async {
  tester.view.physicalSize = const Size(1200, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final container = ProviderContainer(
    overrides: [
      offlinePosServiceProvider.overrideWith((ref) => service),
      staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
      posRepositoryProvider.overrideWith((ref) => repository),
      posRealtimeWatcherProvider.overrideWith((ref) {}),
      posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
      posBoardProvider.overrideWith((ref) async => board),
      if (service != null)
        offlinePosConnectivityProvider.overrideWith(
          (ref) => Stream.value(false),
        ),
      if (service != null)
        printerSettingsStoreProvider.overrideWithValue(_EnabledPrinter()),
      posMenuProvider.overrideWith(
        (ref) async => const PosMenuData(
          categories: [],
          menuItems: [_item],
          modifierGroupsByItem: {},
        ),
      ),
    ],
  );
  addTearDown(container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp(theme: merchantFixtureTheme, home: const PosScreen()),
    ),
  );
  await tester.pumpAndSettle();
  container.read(posSaleProvider.notifier)
    ..setOrderType(PosOrderType.takeAway)
    ..setCustomerName('Aina')
    ..addItem(_item);
  await tester.pump();
  return container;
}

Future<void> _submitCashSale(WidgetTester tester) async {
  await tester.tap(find.text('Charge RM 12.50'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('Cash received'));
  await tester.pumpAndSettle();
}
