import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/utils/order_fields.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/providers/kitchen_providers.dart';
import 'package:madkrapow_merchant/generated/tables/orders.dart';

void main() {
  test('the queue filter mirrors the web kitchen constant', () {
    expect(
      MerchantOrderRepository.kitchenQueueOrFilter,
      'status.in.(paid,accepted,preparing,ready),'
      'and(status.eq.pending,delivery_type.eq.dine_in),'
      'and(status.eq.pending,source.eq.counter),'
      'and(status.eq.delivered,source.eq.counter,delivery_type.eq.self_pickup,kitchen_status.in.(paid,preparing))',
    );
  });

  group('visibleKitchenCards', () {
    final now = DateTime(2026, 12, 12, 18);

    test('keeps a ticket younger than the auto-hide limit', () {
      final cards = visibleKitchenCards([
        _card(createdAt: now.subtract(const Duration(minutes: 59))),
      ], now: now);

      expect(cards, hasLength(1));
    });

    test('keeps a ticket exactly at the auto-hide limit', () {
      final cards = visibleKitchenCards([
        _card(createdAt: now.subtract(const Duration(minutes: 60))),
      ], now: now);

      expect(cards, hasLength(1));
    });

    test('hides a ticket strictly older than the auto-hide limit', () {
      final cards = visibleKitchenCards([
        _card(
          createdAt: now.subtract(
            const Duration(minutes: 60, seconds: 1),
          ),
        ),
      ], now: now);

      expect(cards, isEmpty);
    });

    test('hides an old ticket without changing its status', () {
      final order = _order(
        createdAt: now.subtract(const Duration(hours: 2)),
      );

      visibleKitchenCards([
        KitchenOrderCardData(order: order, items: const []),
      ], now: now);

      expect(order.status, 'preparing');
      expect(order.kitchenStatus, isNull);
    });

    test('keeps dropping tickets the kitchen has finished', () {
      final cards = visibleKitchenCards([
        _card(createdAt: now, status: 'completed'),
      ], now: now);

      expect(cards, isEmpty);
    });
  });

  group('isKitchenActive', () {
    test('keeps every paid-through-ready ticket', () {
      for (final status in ['paid', 'accepted', 'preparing', 'ready']) {
        expect(isKitchenActive(status: status), isTrue, reason: status);
      }
    });

    test('keeps a pending dine-in ticket', () {
      expect(
        isKitchenActive(status: 'pending', deliveryType: 'dine_in'),
        isTrue,
      );
    });

    test('keeps a pending counter ticket', () {
      expect(
        isKitchenActive(
          status: 'pending',
          deliveryType: 'self_pickup',
          source: 'counter',
        ),
        isTrue,
      );
    });

    test('drops an abandoned web checkout', () {
      expect(
        isKitchenActive(
          status: 'pending',
          deliveryType: 'delivery',
          source: 'web',
        ),
        isFalse,
      );
    });

    test(
      'keeps delivered counter pickups only while kitchen work is active',
      () {
        for (final kitchenStatus in ['paid', 'preparing']) {
          expect(
            isKitchenActive(
              status: 'delivered',
              source: 'counter',
              deliveryType: 'self_pickup',
              kitchenStatus: kitchenStatus,
            ),
            isTrue,
          );
        }
        for (final kitchenStatus in [null, 'ready']) {
          expect(
            isKitchenActive(
              status: 'delivered',
              source: 'counter',
              deliveryType: 'self_pickup',
              kitchenStatus: kitchenStatus,
            ),
            isFalse,
          );
        }
        expect(
          isKitchenActive(
            status: 'delivered',
            source: 'web',
            deliveryType: 'self_pickup',
            kitchenStatus: 'paid',
          ),
          isFalse,
        );
        expect(
          isKitchenActive(
            status: 'delivered',
            source: 'counter',
            deliveryType: 'dine_in',
            kitchenStatus: 'paid',
          ),
          isFalse,
        );
      },
    );

    test('drops terminal states', () {
      for (final status in ['cancelled', 'completed', 'picked_up']) {
        expect(
          isKitchenActive(
            status: status,
            deliveryType: 'dine_in',
            source: 'counter',
          ),
          isFalse,
          reason: status,
        );
      }
    });
  });
}

KitchenOrderCardData _card({
  required DateTime createdAt,
  String status = 'preparing',
}) => KitchenOrderCardData(
  order: _order(createdAt: createdAt, status: status),
  items: const [],
);

OrdersRow _order({required DateTime createdAt, String status = 'preparing'}) {
  final createdAtIso = createdAt.toIso8601String();

  return OrdersRow.fromJson({
    'id': 'o-$createdAtIso',
    'order_number': 'TEST001',
    'status': status,
    'subtotal_cents': 1200,
    'delivery_fee_cents': 0,
    'discount_cents': 0,
    'total_cents': 1200,
    'created_at': createdAtIso,
    'updated_at': createdAtIso,
    'delivery_type': 'dine_in',
    'source': 'counter',
    'fulfillment_type': 'asap',
    'order_kind': 'standard',
    'dispatch_status': 'not_ready',
    'approval_status': 'auto_approved',
    'hubbo_pos_sync_status': 'pending',
    'requires_manual_review': false,
    'include_cutlery': false,
  });
}
