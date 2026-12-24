import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../printing/providers/printer_providers.dart';
import '../../providers/admin_order_providers.dart';
import '../../providers/kitchen_providers.dart';
import '../../../../generated/tables/orders.dart';
import '../../../../core/utils/order_fields.dart';
import '../../../../core/widgets/realtime_status_pill.dart';
import '../widgets/kitchen_order_card.dart';
import '../../../../core/widgets/merchant_error_snack_bar.dart';

/// The statuses the kitchen itself drives: start cooking a paid ticket, then
/// mark it ready to leave the pass. Matches the web kitchen's two actions.
const _kitchenTransitions = {'paid': 'preparing', 'preparing': 'ready'};
const _kitchenActionLabels = {
  'paid': 'Start Preparing',
  'preparing': 'Mark Ready',
};

class KitchenDisplayScreen extends ConsumerStatefulWidget {
  const KitchenDisplayScreen({super.key});

  @override
  ConsumerState<KitchenDisplayScreen> createState() =>
      _KitchenDisplayScreenState();
}

class _KitchenDisplayScreenState extends ConsumerState<KitchenDisplayScreen>
    with WidgetsBindingObserver {
  RealtimeChannel? _realtimeChannel;
  Timer? _refreshTimer;
  AppLifecycleState? _lifecycleState;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _lifecycleState = WidgetsBinding.instance.lifecycleState;
    _subscribeToNewOrders();
    // Kitchen RLS hides completed rows, so their update events may be missed.
    _startRefreshTimerIfResumed();

    // Anything that arrived while the app was closed or asleep never fired an
    // event, so claim once the first frame is up. The server only hands out
    // jobs from the last half hour, and only once across devices.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
    });
  }

  /// Realtime can drop without telling the client; the visible board polls
  /// every 30 seconds while the app is resumed, and each tick also retries any
  /// print jobs a previous claim missed.
  void _startRefreshTimerIfResumed() {
    final state = _lifecycleState;
    if (state != null && state != AppLifecycleState.resumed) return;
    _refreshTimer?.cancel();
    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (!mounted) return;
      unawaited(_refresh());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _lifecycleState = state;
    if (state == AppLifecycleState.resumed) {
      if (!mounted) return;
      unawaited(_refresh());
      _startRefreshTimerIfResumed();
      return;
    }
    _refreshTimer?.cancel();
    _refreshTimer = null;
  }

  /// Refetches the board, retries pending print jobs, and completes once the
  /// refetch lands so pull-to-refresh keeps its spinner up until then.
  Future<void> _refresh() async {
    ref.invalidate(kitchenOrderCardsProvider);
    unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
    try {
      await ref.read(kitchenOrderCardsProvider.future);
    } catch (_) {
      // The board renders its own error state with a Retry button.
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _refreshTimer?.cancel();
    if (_realtimeChannel != null) {
      _realtimeChannel!.unsubscribe();
      _realtimeChannel = null;
    }
    super.dispose();
  }

  void _subscribeToNewOrders() {
    final repo = ref.read(merchantOrderRepositoryProvider);
    _realtimeChannel = repo.subscribeToNewOrders(
      onNewOrder: () {
        if (!mounted) return;
        ref.invalidate(kitchenOrderCardsProvider);
        unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
      },
    );
  }

  /// The kitchen's own next step on a POS-completed counter take-away.
  String? _nextKitchenStatusFor(OrdersRow order) {
    if (!order.isDeliveredCounterPickup) return null;
    return _kitchenTransitions[order.kitchenStatus];
  }

  /// A ready self-pickup has no provider to close it, so the pass completes
  /// it; every other ticket follows the two kitchen steps.
  String? _nextStatusFor(OrdersRow order) {
    final mapped = _kitchenTransitions[order.status];
    if (mapped != null) return mapped;
    if (order.status == 'ready' && order.isStaffPickup) return 'delivered';
    return null;
  }

  String _actionLabelFor(OrdersRow order) {
    if (_nextKitchenStatusFor(order) != null) {
      return _kitchenActionLabels[order.kitchenStatus] ?? 'Mark Ready';
    }
    if (order.status == 'ready' && order.isStaffPickup) {
      return 'Complete Order';
    }
    return _kitchenActionLabels[order.status] ?? 'Mark Ready';
  }

  bool _canAdvance(OrdersRow order) =>
      _nextKitchenStatusFor(order) != null || _nextStatusFor(order) != null;

  Future<void> _advanceStatus(OrdersRow order) async {
    final nextKitchenStatus = _nextKitchenStatusFor(order);
    final nextStatus = _nextStatusFor(order);
    if (nextKitchenStatus == null && nextStatus == null) return;

    final repo = ref.read(merchantOrderRepositoryProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    try {
      if (nextKitchenStatus != null) {
        await repo.updateKitchenStatus(order.id, nextKitchenStatus);
      } else {
        await repo.updateOrderStatus(order.id, nextStatus!);
      }
    } catch (e) {
      // A 409 means another device already moved this ticket. The board must
      // resync either way, or the stale card lingers until the 30s timer.
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          merchantErrorSnackBar(context, content: Text(e.toString())),
        );
      }
    } finally {
      container.invalidate(kitchenOrderCardsProvider);
      container.invalidate(adminOrdersProvider);
      container.invalidate(orderTabCountProvider);
      container.invalidate(adminOrderDetailProvider(order.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final ordersAsync = ref.watch(kitchenOrderCardsProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Kitchen Display'),
        actions: [
          const RealtimeStatusPill(),
          IconButton(
            tooltip: 'Refresh',
            onPressed: () => unawaited(_refresh()),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ordersAsync.when(
          data: (orders) {
            final visible = visibleKitchenCards(orders);
            if (visible.isEmpty) {
              return _FillScroll(child: _EmptyState());
            }

            return LayoutBuilder(
              builder: (context, constraints) =>
                  _ticketBoard(context, visible, constraints.maxWidth),
            );
          },
          loading: () => const _FillScroll(
            child: Center(child: CircularProgressIndicator()),
          ),
          error: (err, _) => _FillScroll(
            child: _ErrorState(
              message: err.toString(),
              onRetry: () => unawaited(_refresh()),
            ),
          ),
        ),
      ),
    );
  }

  /// Lays tickets out in 1/2/3 columns, each card at its natural height so no
  /// item or addon is ever hidden behind an inner scroll.
  Widget _ticketBoard(
    BuildContext context,
    List<KitchenOrderCardData> orders,
    double maxWidth,
  ) {
    const horizontalPadding = 16.0;
    const spacing = 16.0;

    final crossAxisCount = maxWidth < 600
        ? 1
        : maxWidth < 900
        ? 2
        : 3;

    final cardWidth =
        (maxWidth -
            (horizontalPadding * 2) -
            (spacing * (crossAxisCount - 1))) /
        crossAxisCount;

    return CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [
        SliverPadding(
          padding: const EdgeInsets.only(top: 8),
          sliver: SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: horizontalPadding,
                vertical: 8,
              ),
              child: Text(
                '${orders.length} active order${orders.length != 1 ? 's' : ''}',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ),
        ),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(
            horizontalPadding,
            0,
            horizontalPadding,
            16,
          ),
          sliver: SliverToBoxAdapter(
            child: Wrap(
              spacing: spacing,
              runSpacing: spacing,
              children: [
                for (final ticket in orders)
                  SizedBox(
                    width: cardWidth,
                    child: KitchenOrderCard(
                      order: ticket.order,
                      items: ticket.items,
                      actionLabel: _actionLabelFor(ticket.order),
                      onMarkReady: _canAdvance(ticket.order)
                          ? () => _advanceStatus(ticket.order)
                          : null,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// Makes a centred state (empty, loading, error) pull-to-refreshable even
/// though its content is shorter than the viewport.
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

class _EmptyState extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Card(
        margin: const EdgeInsets.all(32),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 64, horizontal: 32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 80,
                height: 80,
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surfaceContainerHighest,
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  Icons.access_time,
                  size: 40,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 24),
              Text(
                'No Active Orders',
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w500,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                'New orders will appear here automatically',
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ErrorState extends StatelessWidget {
  const _ErrorState({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Card(
        margin: const EdgeInsets.all(32),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.error_outline,
                size: 48,
                color: Theme.of(context).colorScheme.error,
              ),
              const SizedBox(height: 16),
              Text(
                message,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  color: Theme.of(context).colorScheme.error,
                ),
              ),
              const SizedBox(height: 16),
              OutlinedButton(onPressed: onRetry, child: const Text('Retry')),
            ],
          ),
        ),
      ),
    );
  }
}
