import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../generated/database.dart';
import 'merchant_api_client.dart';

enum OrderTab { preparing, ready, upcoming, history }

const orderListLimit = 200;

const _terminalStatuses = ['picked_up', 'delivered', 'cancelled'];

PostgrestFilterBuilder<Result> _filterTab<Result>(
  PostgrestFilterBuilder<Result> query,
  OrderTab tab,
) => switch (tab) {
  OrderTab.preparing =>
    query
        .inFilter('status', ['pending', 'paid', 'accepted', 'preparing'])
        .eq('fulfillment_type', 'asap'),
  OrderTab.ready => query.eq('status', 'ready').eq('fulfillment_type', 'asap'),
  OrderTab.upcoming =>
    query
        .or('order_kind.eq.bulk,fulfillment_type.eq.scheduled')
        .not('status', 'in', '(${_terminalStatuses.join(',')})'),
  OrderTab.history => query.inFilter('status', _terminalStatuses),
};

/// PostgREST carries an `in.(...)` filter in the request URL, so an id list
/// built from data can outgrow proxy URL limits. Batching keeps every request
/// comfortably small; because the filter is by `order_item_id`, all modifiers
/// for a given item still land in the same batch, so per-item ordering holds.
const _idBatchSize = 150;

/// Order columns plus the channel identity shown as the merchant-facing
/// reference for GrabFood orders.
const _orderSelect = '*, channel_orders(channel, external_order_number)';

/// Whether [error] is PostgREST rejecting `orders.kitchen_status` because the
/// column is unknown: the migration was not applied, or the schema cache is
/// stale. The kitchen board falls back to its base queue instead of failing.
bool _isUnknownKitchenStatusColumn(Object? error) {
  if (error is! PostgrestException) return false;
  if (error.code == 'PGRST204' || error.code == '42703') return true;
  final message = error.message.toLowerCase();
  return message.contains('kitchen_status') &&
      message.contains('does not exist');
}

/// Splits [ids] into consecutive batches of at most [size] entries.
///
/// Order and contents are preserved, so concatenating the results of a batched
/// query yields the same rows as one unbounded query would have.
List<List<T>> batchIds<T>(List<T> ids, int size) {
  assert(size > 0, 'batch size must be positive');

  final batches = <List<T>>[];
  for (var start = 0; start < ids.length; start += size) {
    batches.add(ids.sublist(start, (start + size).clamp(0, ids.length)));
  }
  return batches;
}

/// An order item together with its selected modifiers/addons.
class OrderItemWithModifiers {
  final OrderItemsRow item;
  final List<OrderItemModifiersRow> modifiers;

  OrderItemWithModifiers({
    required this.item,
    required this.modifiers,
  });
}

/// Groups flat `order_items` and `order_item_modifiers` rows by order.
///
/// Both inputs are expected to arrive ordered by `created_at`, and that order is
/// preserved: modifiers keep their relative order within an item, and items keep
/// theirs within an order. Modifiers whose item is absent from [items] are
/// dropped rather than creating a phantom entry.
Map<String, List<OrderItemWithModifiers>> groupItemsAndModifiers(
  List<OrderItemsRow> items,
  List<OrderItemModifiersRow> modifiers,
) {
  final modifiersByItemId = <String, List<OrderItemModifiersRow>>{};
  for (final modifier in modifiers) {
    modifiersByItemId.putIfAbsent(modifier.orderItemId, () => []).add(modifier);
  }

  final byOrderId = <String, List<OrderItemWithModifiers>>{};
  for (final item in items) {
    byOrderId.putIfAbsent(item.orderId, () => []).add(
          OrderItemWithModifiers(
            item: item,
            modifiers: modifiersByItemId[item.id] ?? const [],
          ),
        );
  }

  return byOrderId;
}

/// Hybrid order repository:
/// - Reads: Supabase client directly (RLS-enforced, admin SELECT policies)
/// - Writes: Via MerchantApiClient -> webapp API route (validation + audit trail)
class MerchantOrderRepository {
  MerchantOrderRepository(this._supabase, this._apiClient);

  final SupabaseClient _supabase;
  final MerchantApiClient _apiClient;

  /// Supabase Realtime identifies channels by topic and `subscribe()` leaves any
  /// other open channel with the same topic. Two mounted screens (orders and
  /// kitchen) subscribing to the same topic would evict each other, so every
  /// subscription gets its own topic suffix.
  int _channelSequence = 0;

  String _uniqueTopic(String base) => '$base:${++_channelSequence}';

  Future<int> countOrders(OrderTab tab) =>
      _filterTab(_supabase.from('orders').count(), tab);

  Future<List<OrdersRow>> fetchOrders(
    OrderTab tab, {
    DateTime? startDate,
    DateTime? endDate,
  }) async {
    var query = _filterTab(_supabase.from('orders').select(_orderSelect), tab);

    if (startDate != null) {
      query = query.gte('created_at', startDate.toIso8601String());
    }

    if (endDate != null) {
      query = query.lte('created_at', endDate.toIso8601String());
    }

    final response = await query
        .order('created_at', ascending: false)
        .limit(orderListLimit);
    return response.map(OrdersRow.fromJson).toList();
  }

  /// The kitchen queue without the delivered counter-pickup clause. Used when
  /// the deployment does not know `kitchen_status` yet, so the board still
  /// shows the tickets it can.
  static const kitchenBaseOrFilter =
      'status.in.(paid,accepted,preparing,ready),'
      'and(status.eq.pending,delivery_type.eq.dine_in),'
      'and(status.eq.pending,source.eq.counter)';

  /// PostgREST `or=` expression mirroring the web kitchen's `isKitchenActive`:
  /// paid/accepted/preparing/ready, plus pending dine-in and pending counter
  /// tickets (the kitchen starts those before payment is collected).
  ///
  /// A paid counter take-away is completed by the POS the moment it is paid,
  /// so it reaches the board as `delivered`; its `kitchen_status` carries the
  /// cooking journey until `ready`, after which it drops off.
  static const kitchenQueueOrFilter =
      '$kitchenBaseOrFilter,'
      'and(status.eq.delivered,source.eq.counter,'
      'delivery_type.eq.self_pickup,kitchen_status.in.(paid,preparing))';

  /// Active kitchen tickets, filtered at the database so abandoned checkouts
  /// and completed orders cannot crowd out the board.
  ///
  /// A deployment that has not applied the counter-POS migration rejects the
  /// `kitchen_status` clause with an unknown-column error; retrying once with
  /// [kitchenBaseOrFilter] keeps the rest of the board usable.
  Future<List<OrdersRow>> fetchKitchenOrders() async {
    List<Map<String, dynamic>> response;
    try {
      response = await _fetchKitchenOrders(kitchenQueueOrFilter);
    } on PostgrestException catch (error) {
      if (!_isUnknownKitchenStatusColumn(error)) rethrow;
      response = await _fetchKitchenOrders(kitchenBaseOrFilter);
    }
    return response.map(OrdersRow.fromJson).toList();
  }

  Future<List<Map<String, dynamic>>> _fetchKitchenOrders(String orFilter) {
    return _supabase
        .from('orders')
        .select(_orderSelect)
        .or(orFilter)
        .order('created_at', ascending: false)
        .limit(200);
  }

  /// Fetch a single order with items, modifiers, events and payment claim.
  ///
  /// One `get_order_detail` RPC replaces the previous six sequential reads;
  /// RLS still applies because the function runs as the caller.
  Future<OrderDetail> fetchOrderDetail(String orderId) async {
    final result = await _supabase.rpc(
      'get_order_detail',
      params: {'p_order_id': orderId},
    );

    if (result == null) {
      throw StateError('Order $orderId not found');
    }

    final payload = Map<String, dynamic>.from(result as Map);
    final orderJson = Map<String, dynamic>.from(payload['order'] as Map);
    final order = OrdersRow.fromJson(orderJson);

    final itemsWithModifiers = (orderJson['order_items'] as List<dynamic>? ??
            const [])
        .map((json) {
      final itemJson = Map<String, dynamic>.from(json as Map);
      final modifiers = (itemJson['order_item_modifiers'] as List<dynamic>? ??
              const [])
          .map((modifierJson) => OrderItemModifiersRow.fromJson(
                Map<String, dynamic>.from(modifierJson as Map),
              ))
          .toList();
      return OrderItemWithModifiers(
        item: OrderItemsRow.fromJson(itemJson),
        modifiers: modifiers,
      );
    }).toList();

    final events = (payload['events'] as List<dynamic>? ?? const [])
        .map((json) =>
            OrderEventsRow.fromJson(Map<String, dynamic>.from(json as Map)))
        .toList();

    final shipmentJson = payload['shipment'];
    final LalamoveShipmentsRow? shipment = shipmentJson is Map
        ? LalamoveShipmentsRow.fromJson(
            Map<String, dynamic>.from(shipmentJson),
          )
        : null;

    return OrderDetail(
      order: order,
      items: itemsWithModifiers,
      events: events,
      shipment: shipment,
      paymentClaimedByDiner: payload['payment_claimed_by_diner'] == true,
    );
  }

  /// Fetch items (with their modifiers) for many orders at once.
  ///
  /// Costs a small, bounded number of queries regardless of how many orders are
  /// requested, so list screens don't pay a query per row. Grouped by
  /// `order_id`; orders with no items are absent from the map rather than
  /// present with an empty list.
  ///
  /// [orderIds] is expected to be a page of orders (the caller's own limit
  /// bounds the first filter). Item ids are batched — see [_idBatchSize].
  Future<Map<String, List<OrderItemWithModifiers>>> fetchItemsForOrders(
    List<String> orderIds,
  ) async {
    if (orderIds.isEmpty) return const {};

    final itemsRes = await _supabase
        .from('order_items')
        .select()
        .inFilter('order_id', orderIds)
        .order('created_at');

    final items = itemsRes.map((json) => OrderItemsRow.fromJson(json)).toList();
    if (items.isEmpty) return const {};

    final itemIds = items.map((item) => item.id).toList();
    final modifiers = <OrderItemModifiersRow>[];

    for (final batch in batchIds(itemIds, _idBatchSize)) {
      final modifiersRes = await _supabase
          .from('order_item_modifiers')
          .select()
          .inFilter('order_item_id', batch)
          .order('created_at');

      modifiers.addAll(
        modifiersRes.map((json) => OrderItemModifiersRow.fromJson(json)),
      );
    }

    return groupItemsAndModifiers(items, modifiers);
  }

  /// Advance order status via the API route (server-side validation).
  Future<void> updateOrderStatus(String orderId, String newStatus) async {
    await _apiClient.updateOrderStatus(orderId, newStatus);
  }

  /// Advance the kitchen's own progress on a delivered counter take-away.
  Future<void> updateKitchenStatus(String orderId, String newStatus) async {
    await _apiClient.updateKitchenStatus(orderId, newStatus);
  }

  /// Cancel an order via the API route.
  Future<void> cancelOrder(String orderId) async {
    await _apiClient.cancelOrder(orderId);
  }

  /// Approve a bulk order.
  Future<ApproveResult> approveOrder({
    required String orderId,
    required int approvedTotalCents,
    String? reviewNotes,
  }) async {
    return _apiClient.approveOrder(
      orderId: orderId,
      action: 'approve',
      approvedTotalCents: approvedTotalCents,
      reviewNotes: reviewNotes,
    );
  }

  /// Reject a bulk order.
  Future<ApproveResult> rejectOrder({
    required String orderId,
    String? reviewNotes,
  }) async {
    return _apiClient.approveOrder(
      orderId: orderId,
      action: 'reject',
      reviewNotes: reviewNotes,
    );
  }

  /// Subscribe to realtime updates for a specific order.
  ///
  /// [onOrderRecord] receives the new `orders` row so callers can patch a
  /// cached snapshot before the refetch lands. Shipment changes only trigger
  /// [onUpdate], because they do not carry an order row.
  RealtimeChannel subscribeToOrder(
    String orderId, {
    required void Function() onUpdate,
    void Function(Map<String, dynamic> record)? onOrderRecord,
  }) {
    return _supabase
        .channel(_uniqueTopic('order:$orderId'))
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'orders',
          filter: PostgresChangeFilter(
            type: PostgresChangeFilterType.eq,
            column: 'id',
            value: orderId,
          ),
          callback: (payload) {
            if (payload.newRecord.isNotEmpty) {
              onOrderRecord?.call(payload.newRecord);
            }
            onUpdate();
          },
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
        .subscribe();
  }

  /// Subscribe to realtime updates for new orders and status changes.
  RealtimeChannel subscribeToNewOrders({
    required void Function() onNewOrder,
  }) {
    return _supabase
        .channel(_uniqueTopic('admin-orders'))
        .onPostgresChanges(
          event: PostgresChangeEvent.insert,
          schema: 'public',
          table: 'orders',
          callback: (_) => onNewOrder(),
        )
        .onPostgresChanges(
          event: PostgresChangeEvent.update,
          schema: 'public',
          table: 'orders',
          callback: (_) => onNewOrder(),
        )
        .subscribe();
  }

  /// Unsubscribe from a realtime channel.
  void unsubscribeFromChannel(RealtimeChannel channel) {
    _supabase.removeChannel(channel);
  }
}

/// Aggregated order detail with items, events, and optional shipment.
class OrderDetail {
  final OrdersRow order;
  final List<OrderItemWithModifiers> items;
  final List<OrderEventsRow> events;
  final LalamoveShipmentsRow? shipment;

  /// True when the successful payment was self-declared by the diner on the
  /// table QR, so the transfer still needs manual verification.
  final bool paymentClaimedByDiner;

  OrderDetail({
    required this.order,
    required this.items,
    required this.events,
    this.shipment,
    this.paymentClaimedByDiner = false,
  });
}
