import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../providers/realtime_status_provider.dart';

/// A compact AppBar indicator for the realtime connection.
///
/// "Live" means realtime events are arriving; "Reconnecting…" means the app is
/// relying on its 30-second polling fallback until the socket returns.
class RealtimeStatusPill extends ConsumerWidget {
  const RealtimeStatusPill({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status = ref.watch(realtimeConnectionStatusProvider);
    final (color, label, tooltip) = switch (status) {
      RealtimeConnectionStatus.connected => (
        AppColors.of(context).herbText,
        'Live',
        'Realtime connected',
      ),
      RealtimeConnectionStatus.connecting => (
        AppColors.of(context).muted,
        'Connecting',
        'Connecting to realtime',
      ),
      RealtimeConnectionStatus.disconnected => (
        AppColors.of(context).warning,
        'Reconnecting…',
        'Realtime disconnected; polling every 30 seconds',
      ),
    };

    return Tooltip(
      message: tooltip,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 8,
              height: 8,
              decoration: BoxDecoration(color: color, shape: BoxShape.circle),
            ),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                color: color,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
