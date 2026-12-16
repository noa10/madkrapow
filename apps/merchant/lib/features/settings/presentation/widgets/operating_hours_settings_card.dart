import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/settings_repository.dart';
import '../../providers/settings_providers.dart';
import 'operating_hours_editor_screen.dart';
import 'operating_hours_format.dart';

/// A scannable summary of the store's weekly hours.
///
/// The full editor is a separate screen so the settings list stays short:
/// grouped days and today's status here, day-by-day editing behind one button.
class OperatingHoursSettingsCard extends ConsumerStatefulWidget {
  const OperatingHoursSettingsCard({super.key});

  @override
  ConsumerState<OperatingHoursSettingsCard> createState() =>
      _OperatingHoursSettingsCardState();
}

class _OperatingHoursSettingsCardState
    extends ConsumerState<OperatingHoursSettingsCard> {
  StoreHoursSnapshot? _snapshot;
  Timer? _clockTimer;

  @override
  void initState() {
    super.initState();
    _snapshot = ref.read(operatingHoursProvider).valueOrNull;
    _clockTimer = Timer.periodic(const Duration(minutes: 1), (_) {
      if (mounted) setState(() {});
    });
    ref.listenManual(operatingHoursProvider, (_, next) {
      final value = next.valueOrNull;
      if (value != null && !next.isLoading && !next.hasError && mounted) {
        setState(() => _snapshot = value);
      }
    });
  }

  @override
  void dispose() {
    _clockTimer?.cancel();
    super.dispose();
  }

  Future<void> _openEditor(StoreHoursSnapshot current) async {
    final saved = await Navigator.of(context).push<StoreOperatingHours>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (context) => OperatingHoursEditorScreen(
          initialHours: current.hours,
          grabOwned: current.grabOwned,
          pending: current.pending != null,
        ),
      ),
    );
    if (saved == null || !mounted) return;

    setState(() {
      _snapshot = StoreHoursSnapshot(
        hours: current.grabOwned ? current.hours : saved,
        source: current.source,
        pending: current.grabOwned ? saved : null,
      );
    });
    ref.invalidate(operatingHoursProvider);

    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(
            current.grabOwned
                ? 'Saved. GrabFood will apply these hours on the next sync.'
                : 'Business hours saved',
          ),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(operatingHoursProvider);
    final snapshot = async.isLoading || async.hasError
        ? _snapshot ?? async.valueOrNull
        : async.valueOrNull ?? _snapshot;

    if (snapshot == null) {
      if (async.hasError) {
        return _LoadError(
          onRetry: () => ref.invalidate(operatingHoursProvider),
        );
      }
      return const _LoadingCard();
    }

    final theme = Theme.of(context);
    final status = storeOpenStatus(snapshot.hours, storeWallClock());
    final groups = groupStoreOperatingHours(snapshot.hours);
    final openDays = storeOperatingDayKeys
        .where((day) => snapshot.hours[day] != null)
        .length;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Container(
                  width: 38,
                  height: 38,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: AppColors.of(context).accentSoft,
                    borderRadius: AppRadii.mdRadius,
                  ),
                  child: Icon(
                    Icons.schedule,
                    size: 20,
                    color: AppColors.of(context).accent,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Business hours',
                        style: theme.textTheme.titleMedium,
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'When customers can place orders',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: AppColors.of(context).muted,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (snapshot.grabOwned) ...[
              const SizedBox(height: 14),
              _GrabHoursNotice(pending: snapshot.pending != null),
            ],
            const SizedBox(height: 16),
            DecoratedBox(
              decoration: BoxDecoration(
                color: AppColors.of(context).surface2,
                borderRadius: AppRadii.lgRadius,
                border: Border.all(color: AppColors.of(context).border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            _StatusPill(isOpen: status.isOpen),
                            const Spacer(),
                            Text(
                              'This week',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: AppColors.of(context).muted,
                                letterSpacing: 0.8,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Text(
                          _statusDetail(status),
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: AppColors.of(context).muted,
                            height: 1.45,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const Divider(height: 1),
                  for (var index = 0; index < groups.length; index++) ...[
                    _GroupRow(group: groups[index]),
                    if (index < groups.length - 1) const Divider(height: 1),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Text(
                  '$openDays of 7 days open',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.of(context).muted,
                  ),
                ),
                const Spacer(),
                Icon(
                  Icons.public,
                  size: 14,
                  color: AppColors.of(context).muted,
                ),
                const SizedBox(width: 4),
                Text(
                  'Kuala Lumpur time',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.of(context).muted,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              key: const Key('operating-hours-edit'),
              onPressed: () => _openEditor(snapshot),
              icon: const Icon(Icons.edit_outlined, size: 18),
              label: const Text('Edit business hours'),
            ),
          ],
        ),
      ),
    );
  }

  String _statusDetail(StoreOpenStatus status) {
    final current = status.current;
    if (current != null) {
      final close = formatStoreTime12h(current.close);
      final next = status.nextToday;
      if (next == null) return 'Closes at $close.';
      return 'Closes at $close · Reopens at ${formatStoreTime12h(next.open)}.';
    }
    final nextToday = status.nextToday;
    if (nextToday != null) {
      return 'Closed now · Reopens today at '
          '${formatStoreTime12h(nextToday.open)}.';
    }
    return 'Closed now · ${formatStoreNextOpen(status.nextOpen)}.';
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.isOpen});

  final bool isOpen;

  @override
  Widget build(BuildContext context) {
    final color = isOpen
        ? AppColors.of(context).herbText
        : AppColors.of(context).dangerText;
    final background = isOpen
        ? AppColors.of(context).herbSoft
        : AppColors.of(context).dangerSoft;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: background,
        borderRadius: AppRadii.pillRadius,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 6,
            height: 6,
            decoration: BoxDecoration(color: color, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(
            isOpen ? 'Open now' : 'Closed now',
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: color,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

class _GroupRow extends StatelessWidget {
  const _GroupRow({required this.group});

  final StoreHoursGroup group;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final closed = group.hours == null;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 92,
            child: Text(group.label, style: theme.textTheme.bodyMedium),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              formatStoreDayHours(group.hours),
              textAlign: TextAlign.right,
              style: theme.textTheme.bodySmall?.copyWith(
                color: closed
                    ? AppColors.of(context).dangerText
                    : AppColors.of(context).muted,
                height: 1.45,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _GrabHoursNotice extends StatelessWidget {
  const _GrabHoursNotice({required this.pending});

  final bool pending;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.of(context).warningSoft,
        borderRadius: AppRadii.mdRadius,
        border: Border.all(
          color: AppColors.of(context).warning.withValues(alpha: 0.35),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.sync, size: 18, color: AppColors.of(context).warning),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              pending
                  ? 'GrabFood hours are live. A change is waiting for Grab to '
                        'accept it.'
                  : 'GrabFood controls these hours. Edits are sent to Grab and '
                        'applied after it accepts them.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: AppColors.of(context).warning,
                height: 1.45,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _LoadingCard extends StatelessWidget {
  const _LoadingCard();

  @override
  Widget build(BuildContext context) {
    return const Card(
      child: Padding(
        padding: EdgeInsets.all(20),
        child: Row(
          children: [
            SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
            SizedBox(width: 12),
            Text('Loading business hours…'),
          ],
        ),
      ),
    );
  }
}

class _LoadError extends StatelessWidget {
  const _LoadError({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              Icons.error_outline,
              size: 20,
              color: AppColors.of(context).dangerText,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Could not load business hours.',
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Check your connection, then try again.',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: AppColors.of(context).muted,
                    ),
                  ),
                  const SizedBox(height: 8),
                  TextButton(onPressed: onRetry, child: const Text('Retry')),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
