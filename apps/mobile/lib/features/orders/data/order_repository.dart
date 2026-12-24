import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_orders/order_status.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/providers/supabase_provider.dart';
import '../../../generated/tables/lalamove_shipments.dart';
import '../../../generated/tables/order_events.dart';
import '../../../generated/tables/order_items.dart';
import '../../../generated/tables/order_item_modifiers.dart';
import '../../../generated/tables/orders.dart';
import '../models/date_filter.dart';

/// An order item together with its selected modifiers/addons.
class OrderItemWithModifiers {
  final OrderItemsRow item;
  final List<OrderItemModifiersRow> modifiers;

  OrderItemWithModifiers({required this.item, required this.modifiers});
}

class OrderWithDetails {
  const OrderWithDetails({
    required this.order,
    this.items = const [],
    this.events = const [],
    this.shipment,
  });

  final OrdersRow order;
  final List<OrderItemWithModifiers> items;
  final List<OrderEventsRow> events;
  final LalamoveShipmentsRow? shipment;
}

/// An order row augmented with its item count for list views.
class OrderWithItemCount {
  const OrderWithItemCount({required this.order, required this.itemCount});

  final OrdersRow order;
  final int itemCount;
}

class OrderRepository {
  OrderRepository(this._supabase);
  final SupabaseClient _supabase;

  /// Fetch a single order with its items and shipment.
  Future<OrderWithDetails> fetchOrderDetails(String orderId) async {
    final orderRes = await _supabase
        .from('orders')
        .select()
        .eq('id', orderId)
        .single();

    final order = OrdersRow.fromJson(orderRes);

    final itemsRes = await _supabase
        .from('order_items')
        .select()
        .eq('order_id', orderId)
        .order('created_at');

    final items = itemsRes.map((json) => OrderItemsRow.fromJson(json)).toList();

    // Fetch modifiers for all items in this order
    final itemIds = items.map((i) => i.id).toList();
    List<OrderItemModifiersRow> modifiers = [];
    if (itemIds.isNotEmpty) {
      final modifiersRes = await _supabase
          .from('order_item_modifiers')
          .select()
          .inFilter('order_item_id', itemIds)
          .order('created_at');

      modifiers = modifiersRes
          .map((json) => OrderItemModifiersRow.fromJson(json))
          .toList();
    }

    // Group modifiers by order_item_id
    final modifiersByItemId = <String, List<OrderItemModifiersRow>>{};
    for (final m in modifiers) {
      modifiersByItemId.putIfAbsent(m.orderItemId, () => []).add(m);
    }

    final itemsWithModifiers = items
        .map(
          (item) => OrderItemWithModifiers(
            item: item,
            modifiers: modifiersByItemId[item.id] ?? [],
          ),
        )
        .toList();

    LalamoveShipmentsRow? shipment;
    final shipmentRes = await _supabase
        .from('lalamove_shipments')
        .select()
        .eq('order_id', orderId)
        .limit(1);

    if (shipmentRes.isNotEmpty) {
      shipment = LalamoveShipmentsRow.fromJson(shipmentRes.first);
    }

    final eventsRes = await _supabase
        .from('order_events')
        .select()
        .eq('order_id', orderId)
        .order('created_at', ascending: true);

    final events = eventsRes
        .map((json) => OrderEventsRow.fromJson(json))
        .toList();

    return OrderWithDetails(
      order: order,
      items: itemsWithModifiers,
      events: events,
      shipment: shipment,
    );
  }

  /// Fetch order history for the current user, optionally filtered by date range.
  /// Returns orders augmented with their item counts.
  Future<List<OrderWithItemCount>> fetchOrderHistory(
    String userId, {
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    // Resolve customer_id from auth_user_id
    final customerRes = await _supabase
        .from('customers')
        .select('id')
        .eq('auth_user_id', userId)
        .maybeSingle();

    if (customerRes == null) return [];

    final customerId = customerRes['id'] as String;

    var query = _supabase.from('orders').select().eq('customer_id', customerId);

    if (startDate != null) {
      query = query.gte('created_at', startDate.toIso8601String());
    }
    if (endDate != null) {
      query = query.lte('created_at', endDate.toIso8601String());
    }

    final ordersRes = await query
        .order('created_at', ascending: false)
        .limit(200);

    final orders = ordersRes.map((json) => OrdersRow.fromJson(json)).toList();
    if (orders.isEmpty) return [];

    // Fetch item counts in one query
    final orderIds = orders.map((o) => o.id).toList();
    final itemsRes = await _supabase
        .from('order_items')
        .select('order_id, quantity')
        .inFilter('order_id', orderIds);

    final counts = <String, int>{};
    for (final row in itemsRes) {
      final oid = row['order_id'] as String;
      final qty = (row['quantity'] as int?) ?? 1;
      counts[oid] = (counts[oid] ?? 0) + qty;
    }

    return orders
        .map((o) => OrderWithItemCount(order: o, itemCount: counts[o.id] ?? 0))
        .toList();
  }

  /// Fetch order items for reorder functionality.
  Future<List<OrderItemsRow>> fetchOrderItems(String orderId) async {
    final res = await _supabase
        .from('order_items')
        .select()
        .eq('order_id', orderId);

    return res.map((json) => OrderItemsRow.fromJson(json)).toList();
  }

  /// Fetch order items with modifiers for a reorder.
  Future<List<OrderItemWithModifiers>> fetchOrderItemsWithModifiers(
    String orderId,
  ) async {
    final itemsRes = await _supabase
        .from('order_items')
        .select()
        .eq('order_id', orderId)
        .order('created_at');

    final items = itemsRes.map((json) => OrderItemsRow.fromJson(json)).toList();

    final itemIds = items.map((i) => i.id).toList();
    List<OrderItemModifiersRow> modifiers = [];
    if (itemIds.isNotEmpty) {
      final modifiersRes = await _supabase
          .from('order_item_modifiers')
          .select()
          .inFilter('order_item_id', itemIds)
          .order('created_at');

      modifiers = modifiersRes
          .map((json) => OrderItemModifiersRow.fromJson(json))
          .toList();
    }

    final modifiersByItemId = <String, List<OrderItemModifiersRow>>{};
    for (final m in modifiers) {
      modifiersByItemId.putIfAbsent(m.orderItemId, () => []).add(m);
    }

    return items
        .map(
          (item) => OrderItemWithModifiers(
            item: item,
            modifiers: modifiersByItemId[item.id] ?? [],
          ),
        )
        .toList();
  }

  /// Subscribe to realtime updates for an order, including its events row.
  /// This is what the customer detail screen uses so the (eventually) shown
  /// timeline stays in sync with the merchant timeline.
  RealtimeChannel subscribeToOrder(
    String orderId, {
    required void Function() onUpdate,
  }) {
    return _supabase
        .channel('order:$orderId')
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'orders',
          filter: PostgresChangeFilter(
            type: PostgresChangeFilterType.eq,
            column: 'id',
            value: orderId,
          ),
          callback: (_) => onUpdate(),
        )
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'lalamove_shipments',
          filter: PostgresChangeFilter(
            type: PostgresChangeFilterType.eq,
            column: 'order_id',
            value: orderId,
          ),
          callback: (_) => onUpdate(),
        )
        .onPostgresChanges(
          event: PostgresChangeEvent.insert,
          schema: 'public',
          table: 'order_events',
          filter: PostgresChangeFilter(
            type: PostgresChangeFilterType.eq,
            column: 'order_id',
            value: orderId,
          ),
          callback: (_) => onUpdate(),
        )
        .subscribe();
  }

  /// Unsubscribe from realtime updates.
  void unsubscribeFromOrder(RealtimeChannel channel) {
    _supabase.removeChannel(channel);
  }
}

final orderRepositoryProvider = Provider<OrderRepository>((ref) {
  return OrderRepository(ref.watch(supabaseProvider));
});

/// Order detail with realtime updates.
final orderDetailProvider = FutureProvider.family<OrderWithDetails, String>((
  ref,
  orderId,
) async {
  final repo = ref.watch(orderRepositoryProvider);
  return repo.fetchOrderDetails(orderId);
});

/// Active date filter for order history. Defaults to today.
final orderDateFilterProvider = StateProvider<DateFilter>(
  (ref) => DateFilter(),
);

/// Identifies one user's order history for one calendar day.
///
/// The history provider is keyed by this value so a snapshot loaded for one
/// user or day can never resurface when a different day (or user) fails to
/// load — Riverpod keeps the previous value on [AsyncError].
class OrderHistoryQuery {
  const OrderHistoryQuery({
    required this.userId,
    required this.dayStart,
    required this.dayEnd,
  });

  final String userId;
  final DateTime dayStart;
  final DateTime dayEnd;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is OrderHistoryQuery &&
          userId == other.userId &&
          dayStart == other.dayStart &&
          dayEnd == other.dayEnd;

  @override
  int get hashCode => Object.hash(userId, dayStart, dayEnd);
}

/// History query for the signed-in user and selected day, or null when signed
/// out.
final orderHistoryQueryProvider = Provider<OrderHistoryQuery?>((ref) {
  final user = ref.watch(currentUserProvider);
  if (user == null) return null;
  final dateFilter = ref.watch(orderDateFilterProvider);
  return OrderHistoryQuery(
    userId: user.id,
    dayStart: dateFilter.dayStart,
    dayEnd: dateFilter.dayEnd,
  );
});

/// Order history for one user on one day.
final orderHistoryProvider =
    FutureProvider.family<List<OrderWithItemCount>, OrderHistoryQuery>((
      ref,
      query,
    ) async {
      final repo = ref.watch(orderRepositoryProvider);
      return repo.fetchOrderHistory(
        query.userId,
        startDate: query.dayStart,
        endDate: query.dayEnd,
      );
    });

/// Aggregated summary of completed and cancelled orders for the selected date.
final orderSummaryProvider = Provider<OrderSummary>((ref) {
  final query = ref.watch(orderHistoryQueryProvider);
  final orders = query == null
      ? const <OrderWithItemCount>[]
      : ref.watch(orderHistoryProvider(query)).valueOrNull ??
            const <OrderWithItemCount>[];

  final completedCount = orders
      .where((o) => OrderStatusFlow.isCompletedWire(o.order.status))
      .length;
  final cancelledCount = orders
      .where((o) => o.order.status == 'cancelled')
      .length;

  return OrderSummary(
    totalOrders: orders.length,
    completedCount: completedCount,
    cancelledCount: cancelledCount,
  );
});

/// Immutable summary of order counts.
class OrderSummary {
  const OrderSummary({
    required this.totalOrders,
    required this.completedCount,
    required this.cancelledCount,
  });

  final int totalOrders;
  final int completedCount;
  final int cancelledCount;
}
