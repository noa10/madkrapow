import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

/// The Grab order pill: GrabFood's brand green with the Grab wordmark.
///
/// Shared by the hero and the "Two ways to order" section so both entry points
/// stay visually identical. Use [large] for the hero-sized variant. The pill is
/// at least 48dp tall so it meets Material's minimum touch target.
class GrabOrderPill extends StatelessWidget {
  const GrabOrderPill({super.key, this.onTap, this.large = false});

  final VoidCallback? onTap;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        ExcludeSemantics(
          child: Text(
            'grab',
            style: theme.textTheme.labelSmall?.copyWith(
              fontSize: large ? 17 : 15,
              fontWeight: FontWeight.w900,
              letterSpacing: -0.2,
              color: Colors.white,
            ),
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

    final padding = EdgeInsets.symmetric(horizontal: large ? 16 : 14);
    final content = ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 48),
      child: Padding(
        padding: padding,
        child: Center(widthFactor: 1, heightFactor: 1, child: label),
      ),
    );

    if (onTap == null) {
      return Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: padding,
        decoration: const BoxDecoration(
          color: AppColors.grabGreen,
          borderRadius: AppRadii.pillRadius,
        ),
        child: Center(
          widthFactor: 1,
          heightFactor: 1,
          child: label,
        ),
      );
    }

    return MergeSemantics(
      child: Semantics(
        button: true,
        child: Material(
          color: AppColors.grabGreen,
          shape: const StadiumBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            customBorder: const StadiumBorder(),
            child: content,
          ),
        ),
      ),
    );
  }
}