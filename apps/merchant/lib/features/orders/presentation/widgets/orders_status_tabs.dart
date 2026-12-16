import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/merchant_order_repository.dart' show orderListLimit;

/// Pill-style status tabs matching the web admin order list.
///
/// Wraps an existing [TabController] so swiping the page and tapping a pill
/// stay in sync without changing the order-loading behavior. The four tabs
/// split the bar evenly so the whole width reads as one tab bar on both phone
/// and tablet.
class OrdersStatusTabs extends StatelessWidget {
  const OrdersStatusTabs({
    super.key,
    required this.controller,
    required this.labels,
    required this.counts,
  }) : assert(labels.length == counts.length);

  static const height = 62.0;
  final TabController controller;
  final List<String> labels;
  final List<int?> counts;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        return SizedBox(
          height: height,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var index = 0; index < labels.length; index++) ...[
                  if (index > 0) const SizedBox(width: 8),
                  Expanded(
                    child: _StatusTab(
                      label: labels[index],
                      count: counts[index],
                      selected: controller.index == index,
                      onTap: () => controller.animateTo(index),
                    ),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}

class _StatusTab extends StatelessWidget {
  const _StatusTab({
    required this.label,
    required this.count,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final int? count;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final foreground = selected
        ? AppColors.of(context).onAccent
        : AppColors.of(context).muted;
    final stacked = MediaQuery.sizeOf(context).width < 600;

    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: selected
            ? AppColors.of(context).accent
            : AppColors.of(context).surface,
        borderRadius: AppRadii.smRadius,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          // Fills the column the tab was given, so the tap target is the whole
          // pill rather than just the label.
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Center(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Flex(
                  direction: stacked ? Axis.vertical : Axis.horizontal,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      label,
                      style: theme.textTheme.labelMedium?.copyWith(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: foreground,
                      ),
                    ),
                    if (count != null) ...[
                      SizedBox(width: stacked ? 0 : 6, height: stacked ? 2 : 0),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        decoration: BoxDecoration(
                          color:
                              theme.brightness == Brightness.light && !selected
                              ? AppColors.of(context).surface2
                              : Colors.white.withValues(
                                  alpha: selected ? .2 : .1,
                                ),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Text(
                          count! > orderListLimit
                              ? '$orderListLimit+'
                              : '$count',
                          style: TextStyle(
                            color: foreground,
                            fontSize: 10,
                            height: 1.6,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
