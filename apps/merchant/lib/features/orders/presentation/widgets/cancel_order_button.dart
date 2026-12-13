import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_orders/order_status.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../providers/admin_order_providers.dart';
import '../../providers/kitchen_providers.dart';
import '../../../../features/auth/providers/admin_auth_providers.dart';
import '../../../../core/constants/roles.dart';
import '../../../../core/utils/order_fields.dart';

/// Cancel order button placed at the bottom of the order detail screen.
/// Only visible to cashier/admin/manager for orders in cancellable statuses,
/// plus the POS-completed counter pickup case described in [_canCancel].
class CancelOrderButton extends ConsumerWidget {
  const CancelOrderButton({
    super.key,
    required this.orderId,
    required this.currentStatus,
    this.source,
    this.deliveryType,
    this.kitchenStatus,
  });

  final String orderId;
  final String currentStatus;

  /// Fulfilment facts. A POS-completed counter pickup is already `delivered`,
  /// so the server only allows cancelling it while its kitchen work is
  /// tracked and only for admin/manager.
  final String? source;
  final String? deliveryType;
  final String? kitchenStatus;

  bool _canCancelCompletedPickup(StaffRole? role) {
    if (role != StaffRole.admin && role != StaffRole.manager) return false;
    return currentStatus == 'delivered' &&
        isCounterPickupOrder(source: source, deliveryType: deliveryType) &&
        kitchenStatus != null;
  }

  bool _canCancel(StaffRole? role) {
    if (_canCancelCompletedPickup(role)) return true;
    if (!OrderStatusFlow.isCancellableWire(currentStatus)) return false;
    switch (role) {
      case StaffRole.kitchen:
        return false;
      case StaffRole.cashier:
      case StaffRole.admin:
      case StaffRole.manager:
      case null:
        return true;
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final staffRole = ref.watch(staffRoleProvider);
    if (!_canCancel(staffRole)) return const SizedBox.shrink();

    return SizedBox(
      width: double.infinity,
      child: OutlinedButton.icon(
        onPressed: () => _cancelOrder(context),
        icon: Icon(
          Icons.cancel_outlined,
          color: Theme.of(context).colorScheme.error,
        ),
        label: Text(
          'Cancel Order',
          style: TextStyle(color: Theme.of(context).colorScheme.error),
        ),
        style: OutlinedButton.styleFrom(
          side: BorderSide(color: Theme.of(context).colorScheme.error),
          padding: const EdgeInsets.symmetric(vertical: 12),
        ),
      ),
    );
  }

  Future<void> _cancelOrder(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel Order?'),
        content: const Text('This action cannot be undone.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('No'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Yes, Cancel'),
          ),
        ],
      ),
    );

    if (confirmed != true || !context.mounted) return;

    try {
      final container = ProviderScope.containerOf(context, listen: false);
      final repo = container.read(merchantOrderRepositoryProvider);
      await repo.cancelOrder(orderId);
      container.invalidate(adminOrderDetailProvider(orderId));
      container.invalidate(adminOrdersProvider);
      container.invalidate(orderTabCountProvider);
      container.invalidate(kitchenOrderCardsProvider);
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(e.toString()),
            backgroundColor: AppColors.danger,
          ),
        );
      }
    }
  }
}
