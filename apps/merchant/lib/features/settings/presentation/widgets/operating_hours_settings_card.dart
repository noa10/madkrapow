import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/settings_repository.dart';
import '../../providers/settings_providers.dart';

/// Edits the store's opening hours, shared with the web admin and mobile
/// storefront. Checkout on the web, the mobile app, and the ordering bots is
/// blocked while the store is closed. Mirrors the web admin card at
/// `apps/web/src/components/admin/settings/OperatingHoursSettingsCard.tsx`.
class OperatingHoursSettingsCard extends ConsumerStatefulWidget {
  const OperatingHoursSettingsCard({super.key});

  @override
  ConsumerState<OperatingHoursSettingsCard> createState() =>
      _OperatingHoursSettingsCardState();
}

class _OperatingHoursSettingsCardState
    extends ConsumerState<OperatingHoursSettingsCard> {
  static const _days = [
    ('mon', 'Monday'),
    ('tue', 'Tuesday'),
    ('wed', 'Wednesday'),
    ('thu', 'Thursday'),
    ('fri', 'Friday'),
    ('sat', 'Saturday'),
    ('sun', 'Sunday'),
  ];

  static const _defaultOpen = '11:00';
  static const _defaultClose = '22:00';
  static const _timePattern = r'^(?:[01]\d|2[0-3]):[0-5]\d$';

  /// Last value loaded from (or written to) the API.
  StoreOperatingHours? _saved;
  StoreOperatingHours _hours = const {};
  /// Who owns the schedule, and any save Grab has not accepted yet.
  StoreHoursSnapshot? _snapshot;

  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final initial = ref.read(operatingHoursProvider).valueOrNull;
    if (initial != null) _seed(initial);

    // Adopt the stored value on first load and after our own save, but never
    // overwrite edits the user has already started.
    ref.listenManual(operatingHoursProvider, (_, next) {
      final value = next.valueOrNull;
      if (value == null) return;
      if (_saved != null && !_same(value.hours, _saved!)) return;
      setState(() => _seed(value));
    });
  }

  void _seed(StoreHoursSnapshot value) {
    _snapshot = value;
    _saved = _copy(value.hours);
    _hours = _copy(value.hours);
  }

  StoreOperatingHours _copy(StoreOperatingHours source) {
    return {
      for (final day in _days)
        day.$1: switch (source[day.$1]) {
          final Map value => {
            'open': value['open'] ?? _defaultOpen,
            'close': value['close'] ?? _defaultClose,
            // A split day (lunch then dinner) keeps both windows; dropping
            // them here would silently close the dinner service on save.
            if (value['open2'] is String) 'open2': value['open2'] as String,
            if (value['close2'] is String) 'close2': value['close2'] as String,
          },
          _ => null,
        },
    };
  }

  bool _same(StoreOperatingHours a, StoreOperatingHours b) {
    for (final day in _days) {
      final left = a[day.$1];
      final right = b[day.$1];
      if ((left == null) != (right == null)) return false;
      if (left != null &&
          (left['open'] != right?['open'] ||
              left['close'] != right?['close'] ||
              left['open2'] != right?['open2'] ||
              left['close2'] != right?['close2'])) {
        return false;
      }
    }
    return true;
  }

  bool get _dirty {
    final saved = _saved;
    return saved != null && !_same(_hours, saved);
  }

  String? _validationError() {
    final openDays = _days.where((day) => _hours[day.$1] != null).toList();
    if (openDays.isEmpty) {
      return 'Open at least one day so customers can order.';
    }

    for (final day in openDays) {
      final hours = _hours[day.$1]!;
      final open = hours['open'] ?? '';
      final close = hours['close'] ?? '';
      if (!_isTime(open) || !_isTime(close)) {
        return 'Enter a valid time for ${day.$2}.';
      }
      if (_minutes(open) >= _minutes(close)) {
        return 'Closing time must be after opening time on ${day.$2}.';
      }

      final open2 = hours['open2'];
      final close2 = hours['close2'];
      if (open2 != null || close2 != null) {
        if (open2 == null || close2 == null || !_isTime(open2) || !_isTime(close2)) {
          return 'Enter both times for the second window on ${day.$2}.';
        }
        if (_minutes(open2) < _minutes(close) ||
            _minutes(open2) >= _minutes(close2)) {
          return 'The second window on ${day.$2} must start after the first '
              'one closes and end before midnight.';
        }
      }
    }

    return null;
  }

  bool get _canSave =>
      _saved != null &&
      !_saving &&
      _dirty &&
      _validationError() == null;

  Future<void> _save() async {
    final saved = _saved;
    if (saved == null) return;
    final problem = _validationError();
    if (problem != null) {
      _showMessage(problem);
      return;
    }

    final next = _copy(_hours);
    setState(() => _saving = true);
    try {
      await ref
          .read(settingsRepositoryProvider)
          .updateOperatingHours(next);
      if (!mounted) return;
      setState(() {
        _saved = next;
        _hours = next;
      });
      ref.invalidate(operatingHoursProvider);
      // With GrabFood live the edit is only staged: Grab applies it later, so
      // say that instead of implying customers already see it.
      _showMessage(
        (_snapshot?.grabOwned ?? false)
            ? 'Saved. GrabFood will apply these hours on the next sync.'
            : 'Store working hours saved',
      );
    } catch (_) {
      if (!mounted) return;
      _showMessage('Could not save the working hours. Please try again.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _pickTime(String day, String field) async {
    final hours = _hours[day];
    if (hours == null) return;

    final picked = await showTimePicker(
      context: context,
      initialTime: _parseTime(hours[field]) ?? const TimeOfDay(hour: 11, minute: 0),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true),
        child: child!,
      ),
    );
    if (picked == null || !mounted) return;

    setState(() {
      final value = _hours[day] ?? {
        'open': _defaultOpen,
        'close': _defaultClose,
      };
      _hours = {
        ..._hours,
        day: {...value, field: _formatTime(picked)},
      };
    });
  }

  void _toggleDay(String day, bool open) {
    setState(() {
      _hours = {
        ..._hours,
        day: open ? {'open': _defaultOpen, 'close': _defaultClose} : null,
      };
    });
  }

  /// Adds an evening window starting when the first one closes, so the
  /// suggested times are already valid.
  /// A second window must start at or after the first one closes and finish
  /// before midnight, so a day that closes at 23:00 cannot carry one.
  bool _canAddSecondWindow(Map<String, String> hours) =>
      _minutes(hours['close'] ?? _defaultClose) <= 22 * 60;

  void _addSecondWindow(String day) {
    final hours = _hours[day];
    if (hours == null || !_canAddSecondWindow(hours)) return;
    final close = _minutes(hours['close'] ?? _defaultClose);
    // Prefer the dinner hour when the day already closes before it, otherwise
    // start straight after the first window (they may not overlap).
    final start = close < 17 * 60 ? 17 * 60 : close;
    final end = start + 60;
    setState(() {
      _hours = {
        ..._hours,
        day: {
          ...hours,
          'open2': _formatMinutes(start),
          'close2': _formatMinutes(end),
        },
      };
    });
  }

  void _removeSecondWindow(String day) {
    final hours = _hours[day];
    if (hours == null) return;
    setState(() {
      _hours = {
        ..._hours,
        day: {
          'open': hours['open'] ?? _defaultOpen,
          'close': hours['close'] ?? _defaultClose,
        },
      };
    });
  }

  TimeOfDay? _parseTime(String? value) {
    if (value == null || !_isTime(value)) return null;
    final parts = value.split(':');
    return TimeOfDay(
      hour: int.parse(parts[0]),
      minute: int.parse(parts[1]),
    );
  }

  String _formatTime(TimeOfDay time) {
    final hour = time.hour.toString().padLeft(2, '0');
    final minute = time.minute.toString().padLeft(2, '0');
    return '$hour:$minute';
  }

  String _formatMinutes(int total) {
    final hour = (total ~/ 60).toString().padLeft(2, '0');
    final minute = (total % 60).toString().padLeft(2, '0');
    return '$hour:$minute';
  }

  bool _isTime(String value) => RegExp(_timePattern).hasMatch(value);

  /// True when the day has a second (dinner) window.
  bool _isSplit(Map<String, String> hours) =>
      hours['open2'] is String && hours['close2'] is String;

  int _minutes(String value) {
    final parts = value.split(':');
    return int.parse(parts[0]) * 60 + int.parse(parts[1]);
  }

  void _showMessage(String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(operatingHoursProvider);
    final theme = Theme.of(context);

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Store working hours',
                        style: theme.textTheme.titleMedium,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Checkout is blocked while the store is closed. Add a '
                        'second window for a lunch and dinner split. Times are '
                        'Kuala Lumpur time.',
                        style: theme.textTheme.bodySmall,
                      ),
                      if (_snapshot?.grabOwned ?? false) ...[
                        const SizedBox(height: 6),
                        Text(
                          'GrabFood owns this schedule: changes are sent to '
                          "Grab and only take effect once Grab accepts them. "
                          'Until then customers see Grab hours.',
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.primary,
                          ),
                        ),
                        if (_snapshot?.pending != null)
                          Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Text(
                              'A saved change is waiting for Grab.',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.tertiary,
                              ),
                            ),
                          ),
                      ],
                    ],
                  ),
                ),
                const Icon(Icons.schedule),
              ],
            ),
            const SizedBox(height: 12),
            if (async.hasError && _saved == null)
              _LoadError(onRetry: () => ref.invalidate(operatingHoursProvider))
            else if (_saved == null)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Center(child: CircularProgressIndicator()),
              )
            else ...[
              for (final day in _days) _buildDay(day.$1, day.$2),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  if (_dirty)
                    TextButton(
                      onPressed: _saving
                          ? null
                          : () => setState(() => _hours = _copy(_saved!)),
                      child: const Text('Reset'),
                    ),
                  const SizedBox(width: 8),
                  FilledButton(
                    key: const Key('operating-hours-save'),
                    onPressed: _canSave ? _save : null,
                    child: _saving
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Save'),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildDay(String day, String label) {
    final hours = _hours[day];

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        children: [
          Row(
            children: [
              Expanded(child: Text(label)),
              Switch(
                key: Key('operating-hours-$day-switch'),
                value: hours != null,
                onChanged: _saving
                    ? null
                    : (value) => _toggleDay(day, value),
              ),
            ],
          ),
          if (hours != null)
            Padding(
              padding: const EdgeInsets.only(left: 4, right: 4),
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          key: Key('operating-hours-$day-open'),
                          onPressed: _saving
                              ? null
                              : () => _pickTime(day, 'open'),
                          child: Text('Opens ${hours['open']}'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton(
                          key: Key('operating-hours-$day-close'),
                          onPressed: _saving
                              ? null
                              : () => _pickTime(day, 'close'),
                          child: Text('Closes ${hours['close']}'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  if (_isSplit(hours))
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton(
                            key: Key('operating-hours-$day-open2'),
                            onPressed: _saving
                                ? null
                                : () => _pickTime(day, 'open2'),
                            child: Text('Reopens ${hours['open2']}'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton(
                            key: Key('operating-hours-$day-close2'),
                            onPressed: _saving
                                ? null
                                : () => _pickTime(day, 'close2'),
                            child: Text('Closes ${hours['close2']}'),
                          ),
                        ),
                        IconButton(
                          key: Key('operating-hours-$day-remove-second'),
                          tooltip: 'Remove second window',
                          onPressed: _saving
                              ? null
                              : () => _removeSecondWindow(day),
                          icon: const Icon(Icons.close, size: 18),
                        ),
                      ],
                    )
                  else if (_canAddSecondWindow(hours))
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        key: Key('operating-hours-$day-add-second'),
                        onPressed:
                            _saving ? null : () => _addSecondWindow(day),
                        icon: const Icon(Icons.add, size: 18),
                        label: const Text('Add second window'),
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

class _LoadError extends StatelessWidget {
  const _LoadError({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        const Expanded(child: Text('Could not load the working hours')),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ],
    );
  }
}
