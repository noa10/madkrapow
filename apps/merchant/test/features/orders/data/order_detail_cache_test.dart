import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/data/order_detail_cache.dart';
import 'package:madkrapow_merchant/generated/tables/orders.dart';

OrdersRow _order({String status = 'preparing'}) => OrdersRow(
      id: 'order-1',
      orderNumber: 'MK-1',
      status: status,
      totalCents: 1250,
      subtotalCents: 1250,
    );

OrderDetail _detail({String status = 'preparing'}) => OrderDetail(
      order: _order(status: status),
      items: const [],
      events: const [],
      paymentClaimedByDiner: true,
    );

void main() {
  group('OrderDetailCache', () {
    test('returns a stored snapshot and misses an unknown order', () {
      final cache = OrderDetailCache();
      final detail = _detail();

      cache.write('order-1', detail);

      expect(cache.read('order-1')?.detail, same(detail));
      expect(cache.read('order-2'), isNull);
    });

    test('marks a snapshot stale only after the TTL', () {
      var now = DateTime(2026, 12, 6, 10);
      final cache = OrderDetailCache(
        ttl: const Duration(seconds: 30),
        clock: () => now,
      );
      cache.write('order-1', _detail());
      final entry = cache.read('order-1')!;

      now = now.add(const Duration(seconds: 29));
      expect(cache.isStale(entry), isFalse);

      now = now.add(const Duration(seconds: 1));
      expect(cache.isStale(entry), isTrue);
    });

    test('patches the order while preserving the rest of the snapshot', () {
      final cache = OrderDetailCache();
      final detail = _detail(status: 'preparing');
      cache.write('order-1', detail);

      cache.patchOrder('order-1', _order(status: 'ready'));

      final patched = cache.read('order-1')!.detail;
      expect(patched.order.status, 'ready');
      expect(patched.items, same(detail.items));
      expect(patched.events, same(detail.events));
      expect(patched.shipment, same(detail.shipment));
      expect(patched.paymentClaimedByDiner, isTrue);
    });

    test('ignores a patch for an order that was never cached', () {
      final cache = OrderDetailCache();

      cache.patchOrder('order-1', _order(status: 'ready'));

      expect(cache.length, 0);
    });

    test('removes a snapshot', () {
      final cache = OrderDetailCache();
      cache.write('order-1', _detail());

      cache.remove('order-1');

      expect(cache.read('order-1'), isNull);
    });
  });

  group('loadOrderDetail', () {
    test('writes a successful fetch to the cache', () async {
      final cache = OrderDetailCache();
      final detail = _detail();

      final result = await loadOrderDetail(
        orderId: 'order-1',
        fetch: () async => detail,
        cache: cache,
      );

      expect(result, same(detail));
      expect(cache.read('order-1')?.detail, same(detail));
    });

    test('falls back to the cached snapshot when the fetch fails', () async {
      final cache = OrderDetailCache();
      final cached = _detail(status: 'ready');
      cache.write('order-1', cached);

      final result = await loadOrderDetail(
        orderId: 'order-1',
        fetch: () async => throw StateError('rpc unavailable'),
        cache: cache,
      );

      expect(result, same(cached));
    });

    test('rethrows when the fetch fails and nothing is cached', () async {
      final cache = OrderDetailCache();

      await expectLater(
        loadOrderDetail(
          orderId: 'order-1',
          fetch: () async => throw StateError('rpc unavailable'),
          cache: cache,
        ),
        throwsStateError,
      );
    });

    test('a failed fetch does not replace the cached snapshot', () async {
      final cache = OrderDetailCache();
      final cached = _detail(status: 'ready');
      cache.write('order-1', cached);

      await loadOrderDetail(
        orderId: 'order-1',
        fetch: () async => throw StateError('rpc unavailable'),
        cache: cache,
      );

      expect(cache.read('order-1')?.detail, same(cached));
    });
  });
}
