import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_orders/order_status.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../../core/utils/auth_exceptions.dart';
import '../../../../core/utils/order_code.dart';
import '../../../../core/utils/order_fields.dart';
import '../../../../generated/tables/orders.dart';
import '../../../notifications/providers/notification_providers.dart';
import '../../../printing/data/escpos_printer.dart';
import '../../../printing/data/receipt_print_service.dart';
import '../../../printing/providers/printer_providers.dart';
import '../../providers/admin_order_providers.dart';
import '../../data/merchant_order_repository.dart';
import '../../data/orders_row_billplz.dart';
import '../widgets/admin_status_stepper.dart';
import '../widgets/advance_status_button.dart';
import '../widgets/driver_info_card.dart';
import '../widgets/driver_map.dart';
import '../widgets/order_event_timeline.dart';
import '../widgets/order_item_card.dart';
import '../widgets/cancel_order_button.dart';
import '../widgets/provider_badges.dart';

class AdminOrderDetailScreen extends ConsumerStatefulWidget {
  const AdminOrderDetailScreen({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<AdminOrderDetailScreen> createState() =>
      _AdminOrderDetailScreenState();
}

class _AdminOrderDetailScreenState extends ConsumerState<AdminOrderDetailScreen>
    with WidgetsBindingObserver {
  RealtimeChannel? _channel;
  Timer? _pollingTimer;
  bool _acknowledged = false;
  bool _printing = false;
  static const _printChannel = MethodChannel(
    'com.madkrapow.merchant/receipt_print',
  );

  Future<void> _printReceipt() => _printJob('receipt');

  Future<void> _printKitchenDocket() => _printJob('kitchen_docket');

  static String _printSuccessMessage(String type) => type == 'kitchen_docket'
      ? 'Kitchen docket sent to printer'
      : 'Receipt sent to printer';

  static String _jobNoun(String type) =>
      type == 'kitchen_docket' ? 'kitchen docket' : 'receipt';

  Future<void> _printJob(String type) async {
    if (_printing) return;
    final settings = ref.read(printerSettingsProvider);
    if (!settings.isConfigured) {
      await _printViaSystemDialog(type);
      return;
    }
    setState(() => _printing = true);
    try {
      await printReceipt(
        api: ref.read(merchantApiClientProvider),
        printer: ref.read(escPosPrinterProvider),
        settings: settings,
        orderId: widget.orderId,
        type: type,
      );
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(_printSuccessMessage(type))));
      }
    } on PrinterUnreachableException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(error.message),
            action: SnackBarAction(
              label: 'Use system dialog',
              onPressed: () => unawaited(_printViaSystemDialog(type)),
            ),
          ),
        );
      }
    } on ReceiptNotAvailableException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.message)));
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              error is AuthRequiredException
                  ? 'Session expired or access denied. Please sign in again or contact an administrator.'
                  : 'Could not print ${_jobNoun(type)}. Please try again.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _printing = false);
    }
  }

  /// Fallback that renders the job on the server and hands the HTML to
  /// Android's system print dialog.
  Future<void> _printViaSystemDialog([String type = 'receipt']) async {
    // The SnackBar that offers this fallback lives on the root messenger, so it
    // can outlive this screen; bail out instead of touching a disposed State.
    if (!mounted || _printing) return;
    setState(() => _printing = true);
    try {
      final response = await ref
          .read(merchantApiClientProvider)
          .post('/print/jobs/receipt-document', {
            'order_id': widget.orderId,
            'type': type,
          })
          .timeout(const Duration(seconds: 30));
      final html = response['html'];
      if (html is! String || html.trim().isEmpty) {
        throw const FormatException('Invalid receipt document');
      }
      if (!mounted) return;
      await _printChannel.invokeMethod<void>('printReceipt', {'html': html});
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              error is AuthRequiredException
                  ? 'Session expired or access denied. Please sign in again or contact an administrator.'
                  : 'Could not print ${_jobNoun(type)}. Please try again.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _printing = false);
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _subscribeToOrder();
    _startPolling();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_tryAcknowledgeView());
    });
  }

  void _subscribeToOrder() {
    final repo = ref.read(merchantOrderRepositoryProvider);
    final cache = ref.read(orderDetailCacheProvider);
    _channel = repo.subscribeToOrder(
      widget.orderId,
      onOrderRecord: (record) {
        try {
          cache.patchOrder(widget.orderId, OrdersRow.fromJson(record));
        } catch (_) {
          // A partial payload cannot patch the snapshot; the refetch below is
          // authoritative either way.
        }
      },
      onUpdate: () {
        if (!mounted) return;
        ref.invalidate(adminOrderDetailProvider(widget.orderId));
      },
    );
  }

  /// Refetches the detail, retries pending print jobs, and completes once the
  /// refetch lands so pull-to-refresh keeps its spinner up until then.
  Future<void> _refresh() async {
    ref.invalidate(adminOrderDetailProvider(widget.orderId));
    unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
    try {
      await ref.read(adminOrderDetailProvider(widget.orderId).future);
    } catch (_) {
      // The screen falls back to the cached snapshot or shows the error state.
    }
  }

  void _startPolling() {
    // 20-second polling fallback. The detail read is one RPC now, and realtime
    // remains the fast path; this only reconciles a missed event. Auto-stops
    // when the order reaches a terminal status or the app leaves the foreground.
    _pollingTimer?.cancel();
    _pollingTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      if (!mounted) return;
      final lifecycle = WidgetsBinding.instance.lifecycleState;
      if (lifecycle != null && lifecycle != AppLifecycleState.resumed) return;
      final detail = ref
          .read(adminOrderDetailProvider(widget.orderId))
          .valueOrNull;
      final status = detail?.order.status;
      if (status != null && OrderStatusFlow.isTerminalWire(status)) {
        _pollingTimer?.cancel();
        _pollingTimer = null;
        return;
      }
      unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
      ref.invalidate(adminOrderDetailProvider(widget.orderId));
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      ref.invalidate(adminOrderDetailProvider(widget.orderId));
      unawaited(ref.read(autoPrintServiceProvider).printPendingJobs());
      _startPolling();
      unawaited(_tryAcknowledgeView());
    } else {
      _pollingTimer?.cancel();
      _pollingTimer = null;
    }
  }

  /// Marks this device as having seen the order, which stops the server-side
  /// repeats for this device only. Failures are retried on the next resume.
  Future<void> _tryAcknowledgeView() async {
    if (_acknowledged || !mounted) return;
    final route = ModalRoute.of(context);
    if (route?.isCurrent != true) return;
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle != null && lifecycle != AppLifecycleState.resumed) return;

    final notifications = ref.read(localOrderNotificationsProvider);
    if (notifications != null) {
      try {
        await notifications.dismissOrder(widget.orderId);
      } catch (_) {
        debugPrint('Could not dismiss the opened order notification.');
      }
    }

    try {
      final acknowledged = await ref
          .read(orderViewAcknowledgerProvider)
          .acknowledge(widget.orderId);
      if (!acknowledged || !mounted) return;
      _acknowledged = true;
      ref.read(viewedOrderRegistryProvider).add(widget.orderId);
    } catch (_) {
      debugPrint(
        'Could not acknowledge the opened order; repeats remain active.',
      );
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    if (_channel != null) {
      _channel!.unsubscribe();
      _channel = null;
    }
    _pollingTimer?.cancel();
    _pollingTimer = null;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final detailAsync = ref.watch(adminOrderDetailProvider(widget.orderId));
    final cached = ref.watch(orderDetailCacheProvider).read(widget.orderId);
    final detail = detailAsync.valueOrNull ?? cached?.detail;
    // The provider rethrows on failure, so an error (or the initial paint
    // before the first fetch lands) means whatever is on screen is the last
    // saved copy, not a fresh read.
    final showingCached =
        detail != null &&
        (detailAsync.hasError ||
            (detailAsync.valueOrNull == null && cached != null));

    return Scaffold(
      appBar: AppBar(
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: () => unawaited(_refresh()),
            icon: const Icon(Icons.refresh),
          ),
          if (!kIsWeb &&
              defaultTargetPlatform == TargetPlatform.android &&
              detail != null) ...[
            IconButton(
              tooltip: 'Print kitchen docket',
              onPressed: _printing ? null : _printKitchenDocket,
              icon: const Icon(Icons.kitchen_outlined),
            ),
            IconButton(
              tooltip: 'Print receipt',
              onPressed: _printing ? null : _printReceipt,
              icon: _printing
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.print_outlined),
            ),
          ],
        ],
        title: Text(
          detail != null
              ? getOrderDisplayCode(detail.order)
              : generateOrderDisplayCode(widget.orderId),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: detail != null
            ? _OrderDetailContent(
                detail: detail,
                showingCached: showingCached,
                refreshFailed: detailAsync.hasError,
                onRetry: () => unawaited(_refresh()),
              )
            : detailAsync.when(
                data: (d) => _OrderDetailContent(detail: d),
                loading: () => const _FillScroll(
                  child: Center(child: CircularProgressIndicator()),
                ),
                error: (err, _) => _FillScroll(
                  child: _DetailErrorState(
                    message: err.toString(),
                    onRetry: () => unawaited(_refresh()),
                  ),
                ),
              ),
      ),
    );
  }
}

/// Makes a centred state (loading, error) pull-to-refreshable even though its
/// content is shorter than the viewport.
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

class _DetailErrorState extends StatelessWidget {
  const _DetailErrorState({required this.message, required this.onRetry});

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

class _OrderDetailContent extends StatelessWidget {
  const _OrderDetailContent({
    required this.detail,
    this.showingCached = false,
    this.refreshFailed = false,
    this.onRetry,
  });

  final OrderDetail detail;
  final bool showingCached;

  /// True once the latest fetch has finished with an error, so the banner
  /// stops claiming a refresh is still running.
  final bool refreshFailed;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final order = detail.order;
    final pendingNotice = pendingPaymentNoticeFor(order);

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(16),
      children: [
        if (showingCached)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: refreshFailed
                ? Row(
                    children: [
                      Icon(
                        Icons.cloud_off,
                        size: 16,
                        color: Theme.of(context).colorScheme.error,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'Refresh failed. Showing the last saved copy',
                          style: TextStyle(
                            color: Theme.of(context).colorScheme.error,
                            fontSize: 12,
                          ),
                        ),
                      ),
                      if (onRetry != null)
                        TextButton(
                          onPressed: onRetry,
                          child: const Text('Retry'),
                        ),
                    ],
                  )
                : Row(
                    children: [
                      Icon(
                        Icons.history,
                        size: 16,
                        color: AppColors.of(context).muted,
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'Showing the last saved copy while refreshing…',
                        style: TextStyle(
                          color: AppColors.of(context).muted,
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ),
          ),
        // Order header
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          getOrderDisplayCode(order),
                          style: Theme.of(context).textTheme.titleLarge
                              ?.copyWith(fontWeight: FontWeight.bold),
                        ),
                        Text(
                          'System ID: ${order.id}',
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(
                                color: AppColors.of(context).muted,
                                fontSize: 12,
                              ),
                        ),
                      ],
                    ),
                    const Spacer(),
                    if (order.orderKind == 'bulk')
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: Theme.of(context).colorScheme.primaryContainer,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Text(
                          'BULK',
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                            color: Theme.of(context).colorScheme.primary,
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Text('Customer: ${order.customerName ?? 'Unknown'}'),
                if (order.customerPhone != null)
                  Text('Phone: ${order.customerPhone}'),
                Text(
                  'Total: ${formatPrice(order.totalCents)}',
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: AppColors.of(context).emberText,
                  ),
                ),
                Text('Type: ${orderTypeLabel(order.deliveryType)}'),
                if (order.isDineIn)
                  Text(
                    'Table: ${order.tableLabel ?? '—'} · '
                    '${order.pax ?? '—'} pax',
                  ),
                if (order.paymentMethod != null)
                  Text(
                    'Payment: ${orderPaymentMethodLabel(order.paymentMethod)}',
                  ),
                if (order.notes != null) Text('Notes: ${order.notes}'),
                const SizedBox(height: 8),
                ProviderBadges(
                  data: ProviderBadgeData(
                    status: order.status,
                    deliveryType: order.deliveryType,
                    stripePaymentIntentId: order.stripePaymentIntentId,
                    stripeSessionId: order.stripeSessionId,
                    billplzBillId: order.billplzBillId,
                    paymentMethod: order.paymentMethod,
                    lalamoveOrderId: order.lalamoveOrderId,
                    lalamoveQuoteId: order.lalamoveQuoteId,
                    driverName: order.driverName,
                    driverPhone: order.driverPhone,
                  ),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(
                      Icons.flatware,
                      size: 16,
                      color: order.includeCutlery
                          ? AppColors.of(context).herbText
                          : AppColors.of(context).muted,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      order.includeCutlery
                          ? 'Cutlery: Yes'
                          : 'Cutlery: No — customer requested no cutlery',
                      style: TextStyle(
                        color: order.includeCutlery
                            ? AppColors.of(context).herbText
                            : AppColors.of(context).muted,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),

        const SizedBox(height: 16),

        // A table-QR payment claim is self-declared; warn before hand-over.
        if (detail.paymentClaimedByDiner) const _DinerClaimBanner(),

        // Pending-payment banner — parity with the web order detail. An
        // unpaid counter/table-QR ticket is already with the kitchen, so the
        // copy names where to collect; any other pending order is waiting on
        // the Stripe webhook.
        if (pendingNotice != null) _PendingPaymentBanner(notice: pendingNotice),

        // Dispatch trouble banner — visible to staff with admin-side copy and
        // a hint to retry / contact the customer / cancel via existing
        // controls below. Mirrors the web admin banner.
        if (detail.shipment != null)
          _DispatchAdminBanner(dispatchStatus: detail.shipment!.dispatchStatus),

        // Status stepper
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Status',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 8),
                AdminStatusStepper(currentStatus: order.status),
                const SizedBox(height: 12),
                AdvanceStatusButton(
                  orderId: order.id,
                  currentStatus: order.status,
                  source: order.source,
                  deliveryType: order.deliveryType,
                ),
              ],
            ),
          ),
        ),

        const SizedBox(height: 16),

        // Driver info & map (only for delivery orders)
        if (order.deliveryType == 'delivery') ...[
          DriverInfoCard(
            driverName: detail.shipment?.driverName,
            driverPhone: detail.shipment?.driverPhone,
            driverPlate: detail.shipment?.driverPlate,
            driverPhotoUrl: detail.shipment?.driverPhotoUrl,
            driverLocationUpdatedAt: detail.shipment?.driverLocationUpdatedAt,
            shareLink: detail.shipment?.shareLink,
            lalamoveOrderId: order.lalamoveOrderId,
          ),
          if (detail.shipment?.driverLatitude != null &&
              detail.shipment?.driverLongitude != null &&
              order.deliveryAddressJson != null &&
              order.deliveryAddressJson!['latitude'] != null &&
              order.deliveryAddressJson!['longitude'] != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: DriverMap(
                driverLatitude: detail.shipment!.driverLatitude,
                driverLongitude: detail.shipment!.driverLongitude,
                destinationLatitude:
                    (order.deliveryAddressJson!['latitude'] as num).toDouble(),
                destinationLongitude:
                    (order.deliveryAddressJson!['longitude'] as num).toDouble(),
              ),
            ),
          const SizedBox(height: 16),
        ],

        // Order items
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Items (${detail.items.fold<int>(0, (sum, i) => sum + i.item.quantity)})',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 8),
                ...detail.items.map(
                  (item) => OrderItemCard(itemWithModifiers: item),
                ),
              ],
            ),
          ),
        ),

        const SizedBox(height: 16),

        // Events timeline
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Events',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 8),
                OrderEventTimeline(events: detail.events),
              ],
            ),
          ),
        ),

        const SizedBox(height: 16),

        CancelOrderButton(
          orderId: order.id,
          currentStatus: order.status,
          source: order.source,
          deliveryType: order.deliveryType,
          kitchenStatus: order.kitchenStatus,
        ),
      ],
    );
  }
}

/// Warning for a table-QR "I have paid" claim.
///
/// Mirrors the web admin order page: the diner marked the order paid from their
/// own phone, so the server never saw the bank transfer and staff must verify
/// the account before handing the food over.
class _DinerClaimBanner extends StatelessWidget {
  const _DinerClaimBanner();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Card(
        color: AppColors.of(context).warningSoft,
        shape: RoundedRectangleBorder(
          borderRadius: AppRadii.mdRadius,
          side: BorderSide(
            color: AppColors.of(context).warning.withValues(alpha: 0.35),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                Icons.warning_amber_rounded,
                color: AppColors.of(context).warning,
                size: 20,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Payment claimed by the diner — verify the transfer',
                      style: Theme.of(context).textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'This order was marked paid from the diner’s own phone '
                      '(table QR). The server never saw the bank transfer, so '
                      'check the account before handing the food over.',
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PendingPaymentBanner extends StatelessWidget {
  const _PendingPaymentBanner({required this.notice});

  final PendingPaymentNotice notice;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Card(
        color: AppColors.of(context).warningSoft,
        shape: RoundedRectangleBorder(
          borderRadius: AppRadii.mdRadius,
          side: BorderSide(
            color: AppColors.of(context).warning.withValues(alpha: 0.35),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                Icons.schedule,
                color: AppColors.of(context).warning,
                size: 20,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      notice.title,
                      style: Theme.of(context).textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(notice.body),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DispatchAdminBanner extends StatelessWidget {
  const _DispatchAdminBanner({required this.dispatchStatus});
  final String dispatchStatus;

  @override
  Widget build(BuildContext context) {
    final copy = dispatchBanner(dispatchStatus);
    if (copy == null || copy.severity != 'danger') {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Card(
        color: Theme.of(
          context,
        ).colorScheme.errorContainer.withValues(alpha: 0.4),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                Icons.warning_amber_rounded,
                color: Theme.of(context).colorScheme.error,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      copy.title,
                      style: Theme.of(context).textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(copy.body),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
