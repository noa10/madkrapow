import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../../config/routes.dart';
import '../../../../core/constants/roles.dart';
import '../../../../core/widgets/realtime_status_pill.dart';
import '../../../auth/providers/admin_auth_providers.dart';
import '../../../printing/providers/printer_providers.dart';
import '../../providers/admin_order_providers.dart';
import '../utils/realtime_refresh_debouncer.dart';
import '../widgets/daily_date_picker.dart';
import '../widgets/flat_order_list.dart';
import '../widgets/order_stats_card.dart';
import '../widgets/orders_status_tabs.dart';
import '../widgets/total_sales_card.dart';

class AdminOrdersScreen extends ConsumerStatefulWidget {
  const AdminOrdersScreen({super.key});

  @override
  ConsumerState<AdminOrdersScreen> createState() => _AdminOrdersScreenState();
}

class _AdminOrdersScreenState extends ConsumerState<AdminOrdersScreen>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  late TabController _tabController;
  int _lastTabIndex = 0;
  RealtimeChannel? _realtimeChannel;
  Timer? _refreshTimer;
  AppLifecycleState? _lifecycleState;

  /// The feed fires for every order row that changes anywhere, and a round of
  /// kitchen taps or a POS settle produces several in a row. Coalesce them into
  /// one list refresh instead of one fetch per event.
  late final _realtimeRefresh = RealtimeRefreshDebouncer(
    window: const Duration(milliseconds: 600),
    onRefresh: () {
      if (mounted) _invalidateCurrentTab();
    },
  );

  static const _tabs = [
    (label: 'Preparing', tab: OrderTab.preparing),
    (label: 'Ready', tab: OrderTab.ready),
    (label: 'Upcoming', tab: OrderTab.upcoming),
    (label: 'History', tab: OrderTab.history),
  ];

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: _tabs.length, vsync: this);
    _tabController.addListener(_onTabChanged);

    WidgetsBinding.instance.addObserver(this);
    _lifecycleState = WidgetsBinding.instance.lifecycleState;
    _startRefreshTimerIfResumed();

    // Subscribe to realtime new-order notifications
    final repo = ref.read(merchantOrderRepositoryProvider);
    _realtimeChannel = repo.subscribeToNewOrders(
      onNewOrder: () {
        if (!mounted) return;
        _scheduleRealtimeRefresh();
        unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
      },
    );

    // Anything that arrived while the app was closed or asleep never fired an
    // event, so claim once the first frame is up. The server only hands out
    // jobs from the last half hour, and only once across devices.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _refreshTimer?.cancel();
    _realtimeRefresh.dispose();
    _tabController.removeListener(_onTabChanged);
    _tabController.dispose();
    if (_realtimeChannel != null) {
      _realtimeChannel!.unsubscribe();
      _realtimeChannel = null;
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _lifecycleState = state;
    if (state == AppLifecycleState.resumed) {
      if (!mounted) return;
      unawaited(_refreshCurrentTab());
      _startRefreshTimerIfResumed();
      return;
    }
    _refreshTimer?.cancel();
    _refreshTimer = null;
  }

  /// Realtime can drop without telling the client; a visible tab polls every
  /// 30 seconds as a fallback while the app is resumed. The same tick retries
  /// any print jobs a previous claim missed, so a phone left on the orders
  /// screen keeps the printer fed without an always-on POS machine.
  void _startRefreshTimerIfResumed() {
    final state = _lifecycleState;
    if (state != null && state != AppLifecycleState.resumed) return;
    _refreshTimer?.cancel();
    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (!mounted) return;
      unawaited(_refreshCurrentTab());
    });
  }

  void _onTabChanged() {
    if (_lastTabIndex == _tabController.index) return;
    _lastTabIndex = _tabController.index;
    _invalidateCurrentTab();
  }

  void _invalidateCurrentTab() {
    final tab = _tabs[_tabController.index].tab;
    ref.invalidate(adminOrdersProvider(tab));
    ref.invalidate(orderTabCountProvider);
  }

  /// Refreshes the visible tab, retries pending print jobs, and completes once
  /// the refetch lands so pull-to-refresh keeps its spinner up until then.
  Future<void> _refreshCurrentTab() async {
    final tab = _tabs[_tabController.index].tab;
    ref.invalidate(adminOrdersProvider(tab));
    ref.invalidate(orderTabCountProvider);
    unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
    try {
      await ref.read(adminOrdersProvider(tab).future);
    } catch (_) {
      // The tab renders its own error state with a Retry button.
    }
  }

  void _scheduleRealtimeRefresh() => _realtimeRefresh.schedule();

  @override
  Widget build(BuildContext context) {
    final canAccessKitchen =
        ref.watch(staffRoleProvider)?.canAccessKitchen ?? false;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Orders'),
        actions: [
          const RealtimeStatusPill(),
          if (canAccessKitchen)
            IconButton(
              icon: const Icon(Icons.kitchen),
              tooltip: 'Kitchen Display',
              onPressed: () => context.push(AppRoutes.kitchen),
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(OrdersStatusTabs.height),
          child: OrdersStatusTabs(
            controller: _tabController,
            labels: _tabs.map((t) => t.label).toList(),
            counts: [
              for (final item in _tabs)
                item.tab == OrderTab.history
                    ? null
                    : ref.watch(orderTabCountProvider(item.tab)).valueOrNull,
            ],
          ),
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: _tabs.map((t) => _OrdersTabView(tab: t.tab)).toList(),
      ),
    );
  }
}

class _OrdersTabView extends ConsumerWidget {
  const _OrdersTabView({required this.tab});

  final OrderTab tab;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ordersAsync = ref.watch(adminOrdersProvider(tab));

    return RefreshIndicator(
      onRefresh: () async {
        ref.invalidate(adminOrdersProvider(tab));
        ref.invalidate(orderTabCountProvider);
        unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
        try {
          await ref.read(adminOrdersProvider(tab).future);
        } catch (_) {
          // The tab renders its own error state with a Retry button.
        }
      },
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          if (tab == OrderTab.history) ...[
            const SliverToBoxAdapter(child: DailyDatePicker()),
            const SliverToBoxAdapter(child: TotalSalesCard()),
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.only(top: 8, bottom: 4),
                child: OrderStatsCard(),
              ),
            ),
            const SliverToBoxAdapter(child: SizedBox(height: 8)),
          ],
          ordersAsync.when(
            data: (orders) => FlatOrderList(orders: orders, tab: tab),
            loading: () => const SliverFillRemaining(
              hasScrollBody: false,
              child: Center(child: CircularProgressIndicator()),
            ),
            error: (err, _) => SliverFillRemaining(
              hasScrollBody: false,
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(err.toString()),
                    const SizedBox(height: 12),
                    OutlinedButton(
                      onPressed: () {
                        ref.invalidate(adminOrdersProvider(tab));
                        ref.invalidate(orderTabCountProvider);
                      },
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
