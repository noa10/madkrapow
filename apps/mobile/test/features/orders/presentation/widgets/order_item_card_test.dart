import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/orders/data/order_repository.dart';
import 'package:madkrapow_mobile/features/orders/presentation/widgets/order_item_card.dart';
import 'package:madkrapow_mobile/generated/tables/order_items.dart';

void main() {
  group('OrderItemCard', () {
    testWidgets('displays main item name, quantity and line total',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 2,
        menuItemPriceCents: 1200,
        lineTotalCents: 2400,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: [],
              ),
            ),
          ),
        ),
      );

      expect(find.text('Pad Krapow'), findsOneWidget);
      expect(find.text('2x'), findsOneWidget);
      expect(find.text('RM 12.00'), findsOneWidget); // unit price
      expect(find.text('RM 24.00'), findsOneWidget); // line total
    });

    testWidgets('displays notes when present', (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1200,
        notes: 'Less oil please',
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: [],
              ),
            ),
          ),
        ),
      );

      expect(find.text('Note: Less oil please'), findsOneWidget);
    });

    testWidgets('splits pipe-separated channel notes into vertical selection rows',
        (tester) async {
      // Channel orders (GrabFood) flatten selections into a '|'-separated
      // notes string; each segment must render as its own vertical row.
      final item = _makeItem(
        menuItemName: 'Set Krapow Ayam',
        quantity: 1,
        menuItemPriceCents: 1760,
        lineTotalCents: 1760,
        notes: 'Pedas | Plastik | 135g | Thai Holy Basil (Krapow)',
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: [],
              ),
            ),
          ),
        ),
      );

      expect(find.text('Pedas'), findsOneWidget);
      expect(find.text('Plastik'), findsOneWidget);
      expect(find.text('135g'), findsOneWidget);
      expect(find.text('Thai Holy Basil (Krapow)'), findsOneWidget);
      expect(
        find.text('Note: Pedas | Plastik | 135g | Thai Holy Basil (Krapow)'),
        findsNothing,
      );
      expect(find.byIcon(Icons.add_circle_outline), findsNWidgets(4));
    });

    testWidgets('does not display notes section when notes are null',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1200,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: [],
              ),
            ),
          ),
        ),
      );

      expect(find.byIcon(Icons.notes_outlined), findsNothing);
    });
  });
}

OrderItemsRow _makeItem({
  required String menuItemName,
  required int quantity,
  required int menuItemPriceCents,
  required int lineTotalCents,
  String? notes,
}) {
  return OrderItemsRow(
    orderId: 'order-1',
    menuItemId: 'menu-1',
    menuItemName: menuItemName,
    menuItemPriceCents: menuItemPriceCents,
    lineTotalCents: lineTotalCents,
    quantity: quantity,
    notes: notes,
  );
}
