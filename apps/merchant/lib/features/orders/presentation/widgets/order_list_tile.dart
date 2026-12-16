import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../core/utils/auth_exceptions.dart';
import '../../../../core/utils/order_code.dart';
import '../../../../core/utils/order_fields.dart';
import '../../../../generated/tables/orders.dart';
import '../../data/orders_row_billplz.dart';
import '../../providers/admin_order_providers.dart';
import '../../providers/kitchen_providers.dart';
import 'provider_badges.dart';
import '../../../../core/widgets/merchant_error_snack_bar.dart';

/// Next kitchen step offered on an order row. Mirrors the web admin list CTA:
/// a paid ticket starts cooking, a cooking ticket leaves the pass.
///
/// `accepted` is deliberately absent — the canonical spec in
/// `packages/madkrapow_orders/order_status.json` gives it no forward
/// transition, so a button there would only earn a 400 from the API.
const _advanceActions = <String, ({String label, String next})>{
  'paid': (label: 'Start Preparing', next: 'preparing'),
  'preparing': (label: 'Mark as Ready', next: 'ready'),
};

/// Rounded order card matching the web mobile admin order list.
class OrderListTile extends ConsumerWidget {
  const OrderListTile({
    super.key,
    required this.order,
    this.showAdvanceAction = false,
  });

  final OrdersRow order;

  /// Shows the single dynamic forward button. The admin list only turns it on
  /// for the Preparing tab; grouped lists (upcoming/history) leave it off.
  final bool showAdvanceAction;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final advance = showAdvanceAction ? _advanceActions[order.status] : null;
    // Self-pickups have no provider to close them, so staff complete them from
    // the Ready tab — where the inline advance action is off.
    final canComplete = order.status == 'ready' && order.isStaffPickup;
    final updating = ref.watch(orderStatusUpdatesProvider).contains(order.id);

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        color: AppColors.of(context).surface.withValues(alpha: 0.72),
        shape: RoundedRectangleBorder(
          borderRadius: AppRadii.mdRadius,
          side: BorderSide(color: AppColors.of(context).border),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => context.push('/orders/${order.id}'),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          Flexible(
                            child: Text(
                              getOrderDisplayCode(order),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.titleMedium?.copyWith(
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.2,
                                color: AppColors.of(context).sesame,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          StatusPill(status: order.status, dense: true),
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    Text(
                      formatPrice(order.totalCents),
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                        color: AppColors.of(context).foreground,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  order.customerName ?? 'Guest',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: AppColors.of(context).foreground,
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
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
                      dense: true,
                    ),
                    if (order.isDineIn)
                      _MetaPill(
                        icon: Icons.table_restaurant_outlined,
                        // Mirrors the web `getFulfillmentDetail`: name the table
                        // when known, otherwise read as a plain dine-in party,
                        // and omit the party size only when it is unknown.
                        label: _dineInDetail(order),
                        color: AppColors.of(context).sesame,
                      ),
                    if (order.orderKind == 'bulk')
                      _MetaPill(
                        icon: Icons.groups_outlined,
                        label: 'Bulk',
                        color: AppStatusColors.of(
                          'accepted',
                          brightness: Theme.of(context).brightness,
                        ).foreground,
                      ),
                    if (order.includeCutlery)
                      _MetaPill(
                        icon: Icons.flatware,
                        label: 'Cutlery',
                        color: AppColors.of(context).herbText,
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Icon(
                      Icons.schedule,
                      size: 13,
                      color: AppColors.of(context).muted,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      _formatTime(order.createdAt),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: AppColors.of(context).muted,
                      ),
                    ),
                  ],
                ),
                if (advance != null || canComplete) ...[
                  const SizedBox(height: 10),
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton.icon(
                      onPressed: updating
                          ? null
                          : () => _advance(
                              context,
                              ref,
                              canComplete ? 'delivered' : advance!.next,
                            ),
                      icon: Icon(
                        canComplete
                            ? Icons.check_circle_outline
                            : Icons.arrow_forward,
                        size: 18,
                      ),
                      label: Text(
                        canComplete ? 'Complete Order' : advance!.label,
                      ),
                      style: ElevatedButton.styleFrom(
                        textStyle: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _advance(
    BuildContext context,
    WidgetRef ref,
    String nextStatus,
  ) async {
    // The tile can be disposed while the request is in flight: the list
    // refreshes, or the order moves tabs. The ProviderScope above the list owns
    // the container, so capture it before the await and invalidate through it
    // afterwards; this tile's `ref` is unusable once disposed.
    final container = ProviderScope.containerOf(context, listen: false);
    final updates = ref.read(orderStatusUpdatesProvider.notifier);
    if (!updates.begin(order.id)) return;

    try {
      final repo = ref.read(merchantOrderRepositoryProvider);
      await repo.updateOrderStatus(order.id, nextStatus);
    } catch (error) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          merchantErrorSnackBar(
            context,
            content: Text(
              error is AuthRequiredException
                  ? 'Session expired or access denied. Please sign in again or contact an administrator.'
                  : 'Could not update order status. Please retry.',
            ),
          ),
        );
      }
      return;
    } finally {
      updates.finish(order.id);
    }

    // The order can move between any of the list views and the kitchen board
    // after a transition, so refresh the whole family rather than guessing
    // which tab now holds it.
    container.invalidate(adminOrderDetailProvider(order.id));
    container.invalidate(adminOrdersProvider);
    container.invalidate(orderTabCountProvider);
    container.invalidate(kitchenOrderCardsProvider);
  }

  String _formatTime(DateTime dt) {
    final h = dt.hour;
    final m = dt.minute.toString().padLeft(2, '0');
    final ampm = h >= 12 ? 'PM' : 'AM';
    final h12 = h > 12
        ? h - 12
        : h == 0
        ? 12
        : h;
    return '${dt.day}/${dt.month} $h12:$m $ampm';
  }
}

/// Dine-in context for the meta pill, mirroring web `getFulfillmentDetail`.
String _dineInDetail(OrdersRow order) {
  final table = order.tableLabel != null
      ? 'Table ${order.tableLabel}'
      : 'Dine in';
  return order.pax != null ? '$table · ${order.pax} pax' : table;
}

class _MetaPill extends StatelessWidget {
  const _MetaPill({
    required this.icon,
    required this.label,
    required this.color,
  });

  final IconData icon;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: AppRadii.pillRadius,
        border: Border.all(color: color.withValues(alpha: 0.35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 11, color: color),
          const SizedBox(width: 3),
          Text(
            label,
            style: TextStyle(
              fontSize: 10,
              fontWeight: FontWeight.w600,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}
