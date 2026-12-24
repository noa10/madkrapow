import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../config/theme.dart';
import '../../../../core/utils/order_code.dart';
import '../../../../core/widgets/error_banner.dart';
import '../../../cart/providers/cart_provider.dart';
import '../../../cart/data/cart_item.dart';
import '../../data/order_repository.dart';
import '../../data/orders_row_billplz.dart';
import '../widgets/daily_date_picker.dart';
import '../widgets/order_stats_card.dart';
import '../widgets/provider_badges.dart';

class OrderHistoryScreen extends ConsumerStatefulWidget {
  const OrderHistoryScreen({super.key});

  @override
  ConsumerState<OrderHistoryScreen> createState() => _OrderHistoryScreenState();
}

class _OrderHistoryScreenState extends ConsumerState<OrderHistoryScreen>
    with WidgetsBindingObserver {
  Timer? _pollingTimer;
  bool _isReordering = false;
  Future<void>? _refreshInFlight;
  OrderHistoryQuery? _refreshQuery;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle == null || lifecycle == AppLifecycleState.resumed) {
      _startPolling();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollingTimer?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshHistory());
      _startPolling();
    } else {
      _pollingTimer?.cancel();
      _pollingTimer = null;
    }
  }

  void _startPolling() {
    if (_pollingTimer != null) return;
    // 5-second polling to auto-refresh order list (status changes + new orders)
    _pollingTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      // Skip ticks while a fetch is still running so a slow request can
      // finish instead of being restarted every 5 seconds.
      if (_refreshInFlight != null) return;
      unawaited(_refreshHistory());
    });
  }

  Future<void> _refreshHistory() {
    final query = ref.read(orderHistoryQueryProvider);
    if (query == null) return Future<void>.value();
    final inFlight = _refreshInFlight;
    if (inFlight != null && _refreshQuery == query) return inFlight;
    final future = _runRefresh(query);
    _refreshQuery = query;
    _refreshInFlight = future;
    future.whenComplete(() {
      if (identical(_refreshInFlight, future)) {
        _refreshInFlight = null;
        _refreshQuery = null;
      }
    });
    return future;
  }

  Future<void> _runRefresh(OrderHistoryQuery query) async {
    final provider = orderHistoryProvider(query);
    // A fetch already running for this query (initial load, poll or pull) is
    // shared rather than invalidated again.
    if (!ref.read(provider).isLoading) {
      ref.invalidate(provider);
    }
    try {
      await ref.read(provider.future);
    } catch (_) {
      // The error is rendered from the provider state.
    }
  }

  Future<void> _reorderOrder(String orderId) async {
    if (_isReordering) return;
    setState(() => _isReordering = true);

    try {
      final repo = ref.read(orderRepositoryProvider);
      final cartNotifier = ref.read(cartProvider.notifier);
      final itemsWithModifiers = await repo.fetchOrderItemsWithModifiers(
        orderId,
      );

      for (final iw in itemsWithModifiers) {
        final item = iw.item;
        final modifiers = iw.modifiers
            .map(
              (m) => SelectedModifier(
                id: m.modifierId,
                name: m.modifierName,
                priceDeltaCents: m.modifierPriceDeltaCents,
              ),
            )
            .toList();

        cartNotifier.addItem(
          CartItem(
            menuItemId: item.menuItemId,
            unitPrice: item.menuItemPriceCents,
            quantity: item.quantity,
            selectedModifiers: modifiers,
            specialInstructions: item.notes ?? '',
            name: item.menuItemName,
            imageUrl: item.imageUrl,
          ),
        );
      }

      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Added ${itemsWithModifiers.length} items to cart'),
            action: SnackBarAction(
              label: 'View Cart',
              onPressed: () => context.push('/cart'),
            ),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('Failed to reorder: \$e')));
      }
    } finally {
      if (mounted) setState(() => _isReordering = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final query = ref.watch(orderHistoryQueryProvider);
    final ordersAsync = query == null
        ? null
        : ref.watch(orderHistoryProvider(query));

    return Scaffold(
      appBar: AppBar(
        title: const Text('Food Orders'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: () => unawaited(_refreshHistory()),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _refreshHistory,
        child: ordersAsync == null
            ? _HistoryScroll(orders: const [], onReorder: _reorderOrder)
            : ordersAsync.when(
                skipError: true,
                data: (orders) =>
                    _HistoryScroll(orders: orders, onReorder: _reorderOrder),
                loading: () => const _FillScroll(
                  child: Center(child: CircularProgressIndicator()),
                ),
                error: (err, _) => _FillScroll(
                  child: ErrorBanner(
                    message: err.toString(),
                    onRetry: () => unawaited(_refreshHistory()),
                  ),
                ),
              ),
      ),
    );
  }
}

/// Date picker, summary and order list for the selected day.
class _HistoryScroll extends StatelessWidget {
  const _HistoryScroll({required this.orders, required this.onReorder});

  final List<OrderWithItemCount> orders;
  final ValueChanged<String> onReorder;

  @override
  Widget build(BuildContext context) {
    return CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [
        const SliverToBoxAdapter(child: DailyDatePicker()),
        const SliverToBoxAdapter(child: OrderStatsCard()),
        const SliverToBoxAdapter(child: SizedBox(height: 8)),
        if (orders.isEmpty)
          SliverFillRemaining(child: _EmptyOrdersState())
        else
          SliverPadding(
            padding: const EdgeInsets.all(16),
            sliver: SliverList.builder(
              itemCount: orders.length,
              itemBuilder: (context, index) => _OrderCard(
                orderWithCount: orders[index],
                onReorder: () => onReorder(orders[index].order.id),
              ),
            ),
          ),
      ],
    );
  }
}

/// Makes a non-scrolling state (loading/error) pullable inside a
/// [RefreshIndicator].
class _FillScroll extends StatelessWidget {
  const _FillScroll({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [SliverFillRemaining(hasScrollBody: false, child: child)],
    );
  }
}

class _OrderCard extends ConsumerWidget {
  const _OrderCard({required this.orderWithCount, required this.onReorder});
  final OrderWithItemCount orderWithCount;
  final VoidCallback onReorder;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final order = orderWithCount.order;
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: InkWell(
        onTap: () => context.push('/orders/${order.id}'),
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    getOrderDisplayCode(order),
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  _StatusBadge(status: order.status),
                ],
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Icon(
                    order.deliveryType == 'delivery'
                        ? Icons.delivery_dining
                        : Icons.store,
                    size: 14,
                    color: theme.supportingText(darkAlpha: 0.5),
                  ),
                  const SizedBox(width: 4),
                  Text(
                    order.deliveryType == 'delivery'
                        ? 'Delivery'
                        : 'Self Pickup',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.supportingText(darkAlpha: 0.5),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Text(
                    '${orderWithCount.itemCount} ${orderWithCount.itemCount == 1 ? 'item' : 'items'}',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.supportingText(darkAlpha: 0.5),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              ProviderBadges(
                data: ProviderBadgeData(
                  status: order.status,
                  deliveryType: order.deliveryType,
                  stripePaymentIntentId: order.stripePaymentIntentId,
                  stripeSessionId: order.stripeSessionId,
                  billplzBillId: order.billplzBillId,
                  lalamoveOrderId: order.lalamoveOrderId,
                  lalamoveQuoteId: order.lalamoveQuoteId,
                  driverName: order.driverName,
                  driverPhone: order.driverPhone,
                ),
                dense: true,
              ),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    _formatDate(order.createdAt),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.supportingText(darkAlpha: 0.6),
                    ),
                  ),
                  Text(
                    formatPrice(order.totalCents),
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.bold,
                      color: AppColors.of(context).emberText,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: onReorder,
                  icon: const Icon(Icons.replay, size: 16),
                  label: const Text('Reorder'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: theme.colorScheme.primary,
                    side: BorderSide(
                      color: theme.colorScheme.primary.withValues(alpha: 0.3),
                    ),
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    textStyle: const TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String _formatDate(dynamic date) {
    if (date == null) return '';
    final dt = date is DateTime ? date : DateTime.tryParse(date.toString());
    if (dt == null) return date.toString();
    return '${dt.day}/${dt.month}/${dt.year} ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }
}

class _EmptyOrdersState extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dateFilter = ref.watch(orderDateFilterProvider);
    final isToday = dateFilter.displayLabel == 'Today';

    return AppEmptyState(
      icon: Icons.receipt_long_outlined,
      title: isToday ? 'No food orders yet' : 'No food orders on this day',
      message: isToday
          ? 'Place your first order to see it here'
          : 'Try selecting a different date',
    );
  }
}

class _StatusBadge extends StatelessWidget {
  const _StatusBadge({required this.status});
  final String status;

  @override
  Widget build(BuildContext context) {
    return StatusPill(
      status: status,
      label: status == 'picked_up' ? 'On the way' : null,
      dense: true,
    );
  }
}
