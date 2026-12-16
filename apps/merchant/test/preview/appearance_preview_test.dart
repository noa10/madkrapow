import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/presentation/widgets/kitchen_order_card.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_repository.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_models.dart';
import 'package:madkrapow_merchant/features/pos/presentation/screens/pos_screen.dart';
import 'package:madkrapow_merchant/features/pos/providers/offline_pos_providers.dart';
import 'package:madkrapow_merchant/features/pos/providers/pos_providers.dart';
import 'package:madkrapow_merchant/generated/tables/order_items.dart';
import 'package:madkrapow_merchant/generated/tables/orders.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

const _tables = [
  RestaurantTable(
    id: 'a1',
    label: 'A1',
    zone: 'Dining room',
    seats: 4,
    isActive: true,
    sortOrder: 0,
  ),
  RestaurantTable(
    id: 'a2',
    label: 'A2',
    zone: 'Dining room',
    seats: 2,
    isActive: true,
    sortOrder: 1,
  ),
];
const _menu = [
  PosMenuItem(
    id: 'm1',
    name: 'Chicken Krapow',
    description: null,
    imageUrl: null,
    priceCents: 1250,
    isAvailable: true,
    categoryId: 'rice',
    sortOrder: 0,
  ),
  PosMenuItem(
    id: 'm2',
    name: 'Basil Beef',
    description: null,
    imageUrl: null,
    priceCents: 1490,
    isAvailable: true,
    categoryId: 'rice',
    sortOrder: 1,
  ),
  PosMenuItem(
    id: 'm3',
    name: 'Fried Egg',
    description: null,
    imageUrl: null,
    priceCents: 200,
    isAvailable: true,
    categoryId: 'rice',
    sortOrder: 2,
  ),
  PosMenuItem(
    id: 'm4',
    name: 'Thai Milk Tea',
    description: null,
    imageUrl: null,
    priceCents: 600,
    isAvailable: true,
    categoryId: 'drinks',
    sortOrder: 3,
  ),
];

Future<void> _snapshot(WidgetTester tester, GlobalKey key, String name) async {
  final destination = Platform.environment['MADK_APPEARANCE_PREVIEW_DIR'];
  if (destination == null) return;
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 1);
    try {
      final png = (await image.toByteData(format: ui.ImageByteFormat.png))!;
      await Directory(destination).create(recursive: true);
      await File('$destination/$name.png').writeAsBytes(
        png.buffer.asUint8List(png.offsetInBytes, png.lengthInBytes),
        flush: true,
      );
    } finally {
      image.dispose();
    }
  });
}

KitchenOrderCard _ticket(String code, String status, String item, int age) {
  final now = DateTime(2026, 12, 16, 12);
  final created = now.subtract(Duration(minutes: age)).toIso8601String();
  return KitchenOrderCard(
    order: OrdersRow.fromJson({
      'id': code,
      'display_code': code,
      'order_number': code,
      'status': status,
      'subtotal_cents': 1250,
      'delivery_fee_cents': 0,
      'discount_cents': 0,
      'total_cents': 1250,
      'created_at': created,
      'updated_at': created,
      'delivery_type': 'self_pickup',
      'source': 'telegram',
      'fulfillment_type': 'asap',
      'order_kind': 'standard',
      'dispatch_status': 'not_ready',
      'approval_status': 'auto_approved',
      'hubbo_pos_sync_status': 'pending',
      'requires_manual_review': false,
      'include_cutlery': false,
      'notes': 'Less spicy, please.',
    }),
    items: [
      OrderItemWithModifiers(
        item: OrderItemsRow(
          id: '$code-item',
          orderId: code,
          menuItemId: 'preview-fixture',
          menuItemName: item,
          menuItemPriceCents: 1250,
          lineTotalCents: 1250,
          quantity: 1,
        ),
        modifiers: const [],
      ),
    ],
    now: now,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    // The host test renderer otherwise substitutes its Ahem testing font.
    final font = FontLoader(AppTypography.fontFamily);
    font.addFont(
      rootBundle.load(
        'packages/madkrapow_ui/assets/fonts/PlusJakartaSans-Variable.ttf',
      ),
    );
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await Future.wait([font.load(), icons.load()]);
  });

  for (final dark in [false, true]) {
    final name = dark ? 'dark' : 'light';
    final theme = dark ? AppTheme.darkTheme : AppTheme.lightTheme;
    testWidgets('Merchant POS preview ($name), entirely fake data', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1320, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final key = GlobalKey();
      final container = ProviderContainer(
        overrides: [
          offlinePosServiceProvider.overrideWith((ref) => null),
          staffRoleProvider.overrideWith((ref) => StaffRole.cashier),
          posRealtimeWatcherProvider.overrideWith((ref) {}),
          posMenuRealtimeWatcherProvider.overrideWith((ref) {}),
          posBoardProvider.overrideWith(
            (ref) async => const PosBoardData(tables: _tables, openOrders: []),
          ),
          posMenuProvider.overrideWith(
            (ref) async => const PosMenuData(
              categories: [
                PosCategory(id: 'rice', name: 'Kitchen', sortOrder: 0),
                PosCategory(id: 'drinks', name: 'Drinks', sortOrder: 1),
              ],
              menuItems: _menu,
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
            debugShowCheckedModeBanner: false,
            theme: theme,
            home: RepaintBoundary(key: key, child: const PosScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Sale'));
      container.read(posSaleProvider.notifier)
        ..addItem(_menu.first)
        ..addItem(_menu.last);
      await tester.pumpAndSettle();
      expect(find.text('Counter POS'), findsOneWidget);
      expect(find.text('Charge RM 18.50'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await _snapshot(tester, key, 'merchant-pos-$name');
    });

    testWidgets('Merchant kitchen tickets preview ($name), fake orders only', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1150, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final key = GlobalKey();
      await tester.pumpWidget(
        MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: theme,
          home: RepaintBoundary(
            key: key,
            child: Scaffold(
              appBar: AppBar(title: const Text('Kitchen Display')),
              body: Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: _ticket(
                        'MK-104',
                        'preparing',
                        'Chicken Krapow',
                        8,
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: _ticket('MK-105', 'ready', 'Basil Beef', 18),
                    ),
                    const SizedBox(width: 14),
                    Expanded(child: _ticket('MK-106', 'paid', 'Fried Egg', 27)),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('MK-104'), findsOneWidget);
      expect(find.text('MK-105'), findsOneWidget);
      expect(find.text('MK-106'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await _snapshot(tester, key, 'merchant-kitchen-$name');
    });
  }
}
