import 'package:flutter/material.dart';

import '../tokens/app_colors.dart';
import '../tokens/app_radii.dart';
import '../utils/price_formatter.dart';

/// Minimum interactive height for a modifier row.
///
/// The compact POS styling is preserved visually, but the tap target stays at
/// the 48dp Material minimum so stacked add-on groups remain easy to hit.
const double modifierOptionMinHeight = 48;

/// Header for one add-on group, with the POS icon heuristic and choice tag.
class ModifierGroupHeader extends StatelessWidget {
  const ModifierGroupHeader({
    super.key,
    required this.name,
    required this.tag,
    this.enabled = true,
  });

  final String name;
  final String tag;
  final bool enabled;

  static IconData iconFor(String name) {
    final normalized = name.toLowerCase();
    if (normalized.contains('pedas') || normalized.contains('spice')) {
      return Icons.local_fire_department;
    }
    if (normalized.contains('minuman') || normalized.contains('drink')) {
      return Icons.local_drink_outlined;
    }
    if (normalized.contains('basil') || normalized.contains('daun')) {
      return Icons.eco_outlined;
    }
    if (normalized.contains('berat') || normalized.contains('portion')) {
      return Icons.scale_outlined;
    }
    if (normalized.contains('bekas') || normalized.contains('container')) {
      return Icons.takeout_dining_outlined;
    }
    return Icons.tune;
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppColors.of(context);
    final theme = Theme.of(context);
    final disabledColor = theme.colorScheme.onSurface.withValues(alpha: 0.4);

    return Row(
      children: [
        Icon(
          iconFor(name),
          size: 16,
          color: enabled ? palette.ember : disabledColor,
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            name,
            style: theme.textTheme.bodyMedium?.copyWith(
              fontWeight: FontWeight.w800,
              color: enabled ? null : disabledColor,
            ),
          ),
        ),
        Text(
          tag,
          style: theme.textTheme.bodySmall?.copyWith(
            fontSize: 11,
            fontWeight: FontWeight.w600,
            color: enabled ? palette.muted : disabledColor,
          ),
        ),
      ],
    );
  }
}

/// Builds the `Required · 2-3 choices` style tag shown beside a group name.
String modifierGroupTagLabel({
  required bool required,
  required int minSelections,
  required int maxSelections,
}) {
  final String? scope;
  if (maxSelections == 1) {
    scope = '1 choice';
  } else if (maxSelections > 1 &&
      minSelections > 0 &&
      minSelections < maxSelections) {
    scope = '$minSelections-$maxSelections choices';
  } else if (maxSelections > 1 && minSelections == maxSelections) {
    scope = '$minSelections choices';
  } else if (maxSelections > 1) {
    scope = 'Up to $maxSelections choices';
  } else {
    scope = null;
  }

  return [
    required ? 'Required' : 'Optional',
    scope,
  ].where((part) => part != null && part.isNotEmpty).join(' · ');
}

/// One selectable add-on rendered as a compact bordered box.
///
/// Shared by the merchant POS options sheet and the customer item views so
/// selection styling, semantics, and touch targets stay consistent.
class ModifierOptionTile extends StatelessWidget {
  const ModifierOptionTile({
    super.key,
    required this.label,
    required this.selected,
    required this.singleChoice,
    required this.onTap,
    this.priceDeltaCents = 0,
    this.enabled = true,
  });

  final String label;
  final bool selected;
  final bool singleChoice;
  final VoidCallback onTap;
  final int priceDeltaCents;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final palette = AppColors.of(context);
    final textColor = enabled
        ? palette.foreground
        : palette.foreground.withValues(alpha: 0.4);
    final highlighted = selected && enabled;
    final deltaColor = enabled
        ? palette.sesame
        : palette.muted.withValues(alpha: 0.5);

    return Semantics(
      checked: selected,
      enabled: enabled,
      inMutuallyExclusiveGroup: singleChoice,
      child: Material(
        color: highlighted ? palette.accentSoft : palette.surface2,
        shape: RoundedRectangleBorder(
          borderRadius: AppRadii.mdRadius,
          side: BorderSide(
            color: highlighted ? palette.accent : palette.border,
          ),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: enabled ? onTap : null,
          child: ConstrainedBox(
            constraints: const BoxConstraints(
              minHeight: modifierOptionMinHeight,
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Row(
                children: [
                  Icon(
                    singleChoice
                        ? (selected
                              ? Icons.radio_button_checked
                              : Icons.radio_button_off)
                        : (selected
                              ? Icons.check_box
                              : Icons.check_box_outline_blank),
                    size: 19,
                    color: highlighted
                        ? palette.accent
                        : (enabled ? palette.muted : textColor),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      label,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: textColor,
                      ),
                    ),
                  ),
                  if (priceDeltaCents != 0)
                    Text(
                      priceDeltaCents > 0
                          ? '+${formatPrice(priceDeltaCents)}'
                          : '-${formatPrice(priceDeltaCents.abs())}',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: deltaColor,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
