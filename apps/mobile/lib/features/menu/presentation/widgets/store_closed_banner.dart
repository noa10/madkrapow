import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../core/utils/operating_hours.dart';
import '../../data/menu_repository.dart';

class StoreClosedBanner extends ConsumerWidget {
  const StoreClosedBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final settingsAsync = ref.watch(storeSettingsProvider);
    final hours = settingsAsync.value == null
        ? null
        : parseOperatingHours(
            Map<String, dynamic>.from(settingsAsync.value!.operatingHours),
          );
    final nextOpen = hours == null ? null : formatNextOpenTime(hours);

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.of(context).sesameSoft,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: AppColors.of(context).sesame.withValues(alpha: 0.4),
        ),
      ),
      child: Row(
        children: [
          Icon(Icons.schedule, color: AppColors.of(context).sesame),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Currently Closed',
                  style: theme.textTheme.titleSmall?.copyWith(
                    color: AppColors.of(context).sesame,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  nextOpen != null && nextOpen != 'Currently closed'
                      ? '$nextOpen. You can still browse the menu.'
                      : 'You can still browse the menu. Checkout will be available when we open.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.of(context).sesame.withValues(alpha: 0.8),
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
