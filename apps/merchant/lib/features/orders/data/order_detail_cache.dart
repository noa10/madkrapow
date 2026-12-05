import '../../../generated/tables/orders.dart';
import 'merchant_order_repository.dart';

/// A cached order detail and the time it was stored.
class CachedOrderDetail {
  const CachedOrderDetail({required this.detail, required this.cachedAt});

  final OrderDetail detail;
  final DateTime cachedAt;
}

/// In-memory cache of order details.
///
/// The detail screen is often reopened during a shift. Painting the last
/// snapshot immediately keeps the screen useful while the single
/// `get_order_detail` RPC catches up, and the same snapshot is a fallback when
/// that RPC fails. The cache is deliberately process-local: it is a paint aid,
/// not a source of truth.
class OrderDetailCache {
  OrderDetailCache({
    Duration ttl = const Duration(seconds: 30),
    DateTime Function()? clock,
  })  : _ttl = ttl,
        _clock = clock ?? DateTime.now;

  final Duration _ttl;
  final DateTime Function() _clock;
  final Map<String, CachedOrderDetail> _entries = {};

  /// The cached detail for [orderId], or null when nothing was stored.
  CachedOrderDetail? read(String orderId) => _entries[orderId];

  /// Whether [entry] is older than the cache TTL.
  bool isStale(CachedOrderDetail entry) =>
      _clock().difference(entry.cachedAt) >= _ttl;

  /// Stores [detail] as the latest snapshot for [orderId].
  void write(String orderId, OrderDetail detail) {
    _entries[orderId] = CachedOrderDetail(detail: detail, cachedAt: _clock());
  }

  /// Applies a realtime order row to the cached snapshot without dropping its
  /// items, events, shipment or diner-claim flag. Does nothing when the order
  /// has not been cached yet.
  void patchOrder(String orderId, OrdersRow order) {
    final entry = _entries[orderId];
    if (entry == null) return;
    _entries[orderId] = CachedOrderDetail(
      detail: OrderDetail(
        order: order,
        items: entry.detail.items,
        events: entry.detail.events,
        shipment: entry.detail.shipment,
        paymentClaimedByDiner: entry.detail.paymentClaimedByDiner,
      ),
      // A patch is fresher than the snapshot it replaces, but it does not make
      // the rest of the payload fresh. Keep the original timestamp so a stale
      // snapshot still reads as stale.
      cachedAt: entry.cachedAt,
    );
  }

  /// Drops the snapshot for [orderId].
  void remove(String orderId) {
    _entries.remove(orderId);
  }

  /// Number of cached orders. Exposed for diagnostics and tests.
  int get length => _entries.length;
}

/// Fetches an order detail through [fetch], caching success and falling back
/// to the last snapshot when the fetch fails.
///
/// A cache hit never suppresses the network read: the caller always gets the
/// freshest detail it can, and the cache only decides what happens when that
/// read fails.
Future<OrderDetail> loadOrderDetail({
  required String orderId,
  required Future<OrderDetail> Function() fetch,
  required OrderDetailCache cache,
}) async {
  try {
    final detail = await fetch();
    cache.write(orderId, detail);
    return detail;
  } catch (_) {
    final cached = cache.read(orderId);
    if (cached != null) return cached.detail;
    rethrow;
  }
}
