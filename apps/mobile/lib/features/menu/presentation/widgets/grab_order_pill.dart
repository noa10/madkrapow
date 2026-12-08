import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

/// The Grab order pill: GrabFood's brand green with the Grab wordmark.
///
/// Shared by the hero and the "Two ways to order" section so both entry points
/// stay visually identical. Use [large] for the hero-sized variant.
class GrabOrderPill extends StatelessWidget {
  const GrabOrderPill({super.key, this.onTap, this.large = false});

  static const Color grabGreen = Color(0xFF00B14F);

  final VoidCallback? onTap;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          'grab',
          style: theme.textTheme.labelSmall?.copyWith(
            fontSize: large ? 17 : 15,
            fontWeight: FontWeight.w900,
            letterSpacing: -0.2,
            color: Colors.white,
          ),
        ),
        const SizedBox(width: 6),
        Text(
          'Order on GrabFood',
          style: theme.textTheme.labelSmall?.copyWith(
            fontSize: large ? 13 : 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 0,
            color: Colors.white,
          ),
        ),
      ],
    );

    final padding = large
        ? const EdgeInsets.symmetric(horizontal: 16, vertical: 10)
        : const EdgeInsets.symmetric(horizontal: 14, vertical: 8);

    if (onTap == null) {
      return Container(
        padding: padding,
        decoration: BoxDecoration(
          color: grabGreen,
          borderRadius: AppRadii.pillRadius,
        ),
        child: label,
      );
    }

    return Material(
      color: grabGreen,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Padding(padding: padding, child: label),
      ),
    );
  }
}
