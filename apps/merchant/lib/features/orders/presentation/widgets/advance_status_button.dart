import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_orders/order_status.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../providers/admin_order_providers.dart';
import '../../providers/kitchen_providers.dart';
import '../../../../features/auth/providers/admin_auth_providers.dart';
import '../../../../core/constants/roles.dart';
import '../../../../core/utils/auth_exceptions.dart';
import '../../../../core/utils/order_fields.dart';
import '../../../../core/widgets/merchant_error_snack_bar.dart';

/// Button to advance an order to its next valid status. Forward transitions
/// and role gating come from the shared `madkrapow_orders` package; the API
/// route enforces the same map server-side.
class AdvanceStatusButton extends ConsumerStatefulWidget {
  const AdvanceStatusButton({
    super.key,
    required this.orderId,
    required this.currentStatus,
    this.source,
    this.deliveryType,
  });

  final String orderId;
  final String currentStatus;

  /// Fulfilment facts. A ready counter take-away can be completed by staff;
  /// every other fulfilment completes through its own flow.
  final String? source;
  final String? deliveryType;

  @override
  ConsumerState<AdvanceStatusButton> createState() =>
      _AdvanceStatusButtonState();
}

class _AdvanceStatusButtonState extends ConsumerState<AdvanceStatusButton> {
  String? _optimisticStatus;

  String get _effectiveStatus => _optimisticStatus ?? widget.currentStatus;

  @override
  void didUpdateWidget(covariant AdvanceStatusButton oldWidget) {
    super.didUpdateWidget(oldWidget);
    // The server status moved (our refetch or realtime); the optimistic
    // bridge is no longer needed. A new order in the same slot also resets it.
    if (oldWidget.orderId != widget.orderId ||
        oldWidget.currentStatus != widget.currentStatus) {
      _optimisticStatus = null;
    }
  }

  StaffRoleForOrders? _mapRole(StaffRole? role) {
    switch (role) {
      case StaffRole.kitchen:
        return StaffRoleForOrders.kitchen;
      case StaffRole.cashier:
        return StaffRoleForOrders.cashier;
      case StaffRole.admin:
        return StaffRoleForOrders.admin;
      case StaffRole.manager:
        return StaffRoleForOrders.manager;
      case null:
        return null;
    }
  }

  String? _roleAwareNextStatus(StaffRole? role, String currentStatus) {
    final current = parseOrderStatus(currentStatus);
    if (current == null) return null;
    final next = OrderStatusFlow.nextForwardForAdmin(current, _mapRole(role));
    return next?.wire;
  }

  @override
  Widget build(BuildContext context) {
    final staffRole = ref.watch(staffRoleProvider);
    final isUpdating = ref
        .watch(orderStatusUpdatesProvider)
        .contains(widget.orderId);
    if (isUpdating) {
      return SizedBox(
        width: double.infinity,
        child: ElevatedButton.icon(
          onPressed: null,
          icon: _spinner(context),
          label: const Text('Updating…'),
        ),
      );
    }
    final nextStatus = _roleAwareNextStatus(staffRole, _effectiveStatus);
    final isTerminal = nextStatus == null;
    // The shared status map has no ready → delivered step; staff close a ready
    // self-pickup explicitly because no provider will do it.
    final canCompletePickup =
        _effectiveStatus == 'ready' &&
        isStaffPickupOrder(
          source: widget.source,
          deliveryType: widget.deliveryType,
        );

    if (nextStatus == null && canCompletePickup) {
      return SizedBox(
        width: double.infinity,
        child: ElevatedButton.icon(
          onPressed: isUpdating ? null : () => _advanceStatus('delivered'),
          icon: isUpdating
              ? _spinner(context)
              : const Icon(Icons.check_circle_outline),
          label: Text(isUpdating ? 'Updating…' : 'Complete Order'),
        ),
      );
    }

    if (isTerminal) {
      if (_effectiveStatus == 'picked_up' || _effectiveStatus == 'delivered') {
        return Center(
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.task_alt, color: AppColors.of(context).herbText),
              const SizedBox(width: 8),
              Text(
                'Order Complete',
                style: TextStyle(color: AppColors.of(context).herbText),
              ),
            ],
          ),
        );
      }
      if (_effectiveStatus == 'cancelled') {
        return Center(
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.cancel, color: Theme.of(context).colorScheme.error),
              const SizedBox(width: 8),
              Text(
                'Order Cancelled',
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ],
          ),
        );
      }
      return const SizedBox.shrink();
    }

    return SizedBox(
      width: double.infinity,
      child: ElevatedButton.icon(
        onPressed: isUpdating ? null : () => _advanceStatus(nextStatus),
        icon: isUpdating ? _spinner(context) : const Icon(Icons.arrow_forward),
        label: Text(isUpdating ? 'Updating…' : 'Mark ${_label(nextStatus)}'),
      ),
    );
  }

  Widget _spinner(BuildContext context) {
    return SizedBox(
      width: 16,
      height: 16,
      child: CircularProgressIndicator(
        strokeWidth: 2,
        color: Theme.of(context).colorScheme.onPrimary,
      ),
    );
  }

  String _label(String status) {
    final parsed = parseOrderStatus(status);
    return parsed == null ? status : adminLabel(parsed);
  }

  Future<void> _advanceStatus(String? nextStatus) async {
    if (nextStatus == null) return;

    final updates = ref.read(orderStatusUpdatesProvider.notifier);
    // A second tap while the first request is in flight is ignored.
    if (!updates.begin(widget.orderId)) return;

    final previousStatus = _optimisticStatus;
    final repo = ref.read(merchantOrderRepositoryProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    setState(() => _optimisticStatus = nextStatus);

    try {
      await repo.updateOrderStatus(widget.orderId, nextStatus);
    } catch (e) {
      if (mounted) {
        setState(() => _optimisticStatus = previousStatus);
        ScaffoldMessenger.of(context).showSnackBar(
          merchantErrorSnackBar(
            context,
            content: Text(_errorMessage(e)),
            action: SnackBarAction(
              label: 'Retry',
              textColor: Colors.white,
              onPressed: () => _advanceStatus(nextStatus),
            ),
          ),
        );
      }
      return;
    } finally {
      updates.finish(widget.orderId);
    }

    // The optimistic status above shows the new state immediately; these
    // invalidations are what move the order between tabs, and they matter when
    // realtime is unavailable (the 30s timer is the only other fallback).
    container.invalidate(adminOrderDetailProvider(widget.orderId));
    container.invalidate(adminOrdersProvider);
    container.invalidate(orderTabCountProvider);
    container.invalidate(kitchenOrderCardsProvider);
  }

  String _errorMessage(Object error) {
    if (error is AuthRequiredException) {
      return 'Session expired or access denied. Please sign in again.';
    }
    return 'Could not update order status. Please retry.';
  }
}
