import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/merchant_order_repository.dart';

/// Displays a single order item with its modifiers/addons, notes, and pricing.
class OrderItemCard extends StatelessWidget {
  const OrderItemCard({super.key, required this.itemWithModifiers});

  final OrderItemWithModifiers itemWithModifiers;

  @override
  Widget build(BuildContext context) {
    final item = itemWithModifiers.item;
    final modifiers = itemWithModifiers.modifiers;
    // Channel orders (e.g. GrabFood) arrive without structured modifier rows —
    // the sync flattens specifications and selections into a '|'-separated
    // notes string. Split it so every selection renders as its own vertical
    // row, matching how structured modifiers display.
    final noteSegments = splitOrderNotes(item.notes);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Main item row
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Quantity badge
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.primaryContainer,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  '${item.quantity}x',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: Theme.of(context).colorScheme.onPrimaryContainer,
                  ),
                ),
              ),
              const SizedBox(width: 12),
              // Item name and unit price
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.menuItemName,
                      style: const TextStyle(
                        fontWeight: FontWeight.w600,
                        fontSize: 14,
                      ),
                    ),
                    Text(
                      formatPrice(item.menuItemPriceCents),
                      style: TextStyle(
                        fontSize: 12,
                        color: AppColors.of(context).muted,
                      ),
                    ),
                  ],
                ),
              ),
              // Line total
              Text(
                formatPrice(item.lineTotalCents),
                style: TextStyle(
                  fontWeight: FontWeight.w600,
                  fontSize: 14,
                  color: AppColors.of(context).emberText,
                ),
              ),
            ],
          ),

          // Modifiers / addons
          if (modifiers.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 40, top: 4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: modifiers.map((modifier) {
                  return Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Row(
                      children: [
                        Icon(
                          Icons.add_circle_outline,
                          size: 12,
                          color: AppColors.of(context).muted,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            modifier.modifierName,
                            style: TextStyle(
                              fontSize: 12,
                              color: AppColors.of(context).muted,
                            ),
                          ),
                        ),
                        if (modifier.modifierPriceDeltaCents > 0)
                          Text(
                            '+ ${formatPrice(modifier.modifierPriceDeltaCents)}',
                            style: TextStyle(
                              fontSize: 12,
                              color: AppColors.of(context).emberText,
                            ),
                          ),
                      ],
                    ),
                  );
                }).toList(),
              ),
            ),

          // Channel order selections, one row per '|'-separated segment
          if (noteSegments.length > 1)
            Padding(
              padding: const EdgeInsets.only(left: 40, top: 4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final segment in noteSegments)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Row(
                        children: [
                          Icon(
                            Icons.add_circle_outline,
                            size: 12,
                            color: AppColors.of(context).muted,
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              segment,
                              style: TextStyle(
                                fontSize: 12,
                                color: AppColors.of(context).muted,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            )
          // Free-form notes
          else if (noteSegments.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 40, top: 4),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.notes_outlined,
                    size: 12,
                    color: AppColors.of(context).muted,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      'Note: ${noteSegments.single}',
                      style: TextStyle(
                        fontSize: 12,
                        fontStyle: FontStyle.italic,
                        color: AppColors.of(context).muted,
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
