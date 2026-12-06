import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/orders/data/order_repository.dart';
import 'package:madkrapow_mobile/features/orders/presentation/widgets/order_item_card.dart';
import 'package:madkrapow_mobile/generated/tables/order_item_modifiers.dart';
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

    testWidgets('displays modifiers with names and price deltas',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1500,
      );
      final modifiers = [
        _makeModifier(
          orderItemId: 'order-1',
          modifierName: 'Extra Spicy',
          modifierPriceDeltaCents: 100,
        ),
        _makeModifier(
          orderItemId: 'order-1',
          modifierName: 'Add Egg',
          modifierPriceDeltaCents: 200,
        ),
      ];

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: modifiers,
              ),
            ),
          ),
        ),
      );

      expect(find.text('Extra Spicy'), findsOneWidget);
      expect(find.text('+ RM 1.00'), findsOneWidget);
      expect(find.text('Add Egg'), findsOneWidget);
      expect(find.text('+ RM 2.00'), findsOneWidget);
    });

    testWidgets('displays modifier name without price when delta is zero',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1200,
      );
      final modifiers = [
        _makeModifier(
          orderItemId: 'order-1',
          modifierName: 'Normal Spicy',
          modifierPriceDeltaCents: 0,
        ),
      ];

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: modifiers,
              ),
            ),
          ),
        ),
      );

      expect(find.text('Normal Spicy'), findsOneWidget);
      expect(find.text('+ RM 0.00'), findsNothing);
    });

    testWidgets('renders modifiers and channel note rows together',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Set Krapow Ayam',
        quantity: 1,
        menuItemPriceCents: 1760,
        lineTotalCents: 1760,
        notes: 'Pedas | Plastik',
      );
      final modifiers = [
        _makeModifier(
          orderItemId: 'order-1',
          modifierName: 'Add Egg',
          modifierPriceDeltaCents: 0,
        ),
      ];

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: OrderItemCard(
              itemWithModifiers: OrderItemWithModifiers(
                item: item,
                modifiers: modifiers,
              ),
            ),
          ),
        ),
      );

      expect(find.text('Add Egg'), findsOneWidget);
      expect(find.text('Pedas'), findsOneWidget);
      expect(find.text('Plastik'), findsOneWidget);
      expect(find.byIcon(Icons.add_circle_outline), findsNWidgets(3));
    });

    testWidgets('filters empty segments out of pipe-separated notes',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Set Krapow Ayam',
        quantity: 1,
        menuItemPriceCents: 1760,
        lineTotalCents: 1760,
        notes: 'Pedas |  | Plastik',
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
      expect(find.text(''), findsNothing); // no blank row
      expect(find.byIcon(Icons.add_circle_outline), findsNWidgets(2));
    });

    testWidgets('renders a trailing-pipe note as a single free-form note',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1200,
        notes: 'Pedas |',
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

      expect(find.text('Note: Pedas'), findsOneWidget);
    });

    testWidgets('renders whitespace-only notes as no notes section',
        (tester) async {
      final item = _makeItem(
        menuItemName: 'Pad Krapow',
        quantity: 1,
        menuItemPriceCents: 1200,
        lineTotalCents: 1200,
        notes: '   |   ',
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
      expect(find.textContaining('Note:'), findsNothing);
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
      expect(find.textContaining('Note:'), findsNothing);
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

OrderItemModifiersRow _makeModifier({
  required String orderItemId,
  required String modifierName,
  int modifierPriceDeltaCents = 0,
}) {
  return OrderItemModifiersRow(
    orderItemId: orderItemId,
    modifierId: 'mod-${modifierName.hashCode}',
    modifierName: modifierName,
    modifierPriceDeltaCents: modifierPriceDeltaCents,
  );
}
