import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/settings_repository.dart';
import 'operating_hours_format.dart';

/// The days and hours chosen in the day/time sheet.
class StoreDayHoursUpdate {
  const StoreDayHoursUpdate({required this.days, required this.hours});

  final List<String> days;
  final Map<String, String>? hours;
}

Future<StoreDayHoursUpdate?> showOperatingHoursDaySheet(
  BuildContext context, {
  required StoreOperatingHours hours,
  required List<String> selectedDays,
}) {
  return showModalBottomSheet<StoreDayHoursUpdate>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.of(context).surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl)),
    ),
    builder: (context) =>
        _OperatingHoursDaySheet(hours: hours, initialDays: selectedDays),
  );
}

class _PeriodDraft {
  const _PeriodDraft({required this.open, required this.close});

  final String open;
  final String close;

  _PeriodDraft copyWith({String? open, String? close}) {
    return _PeriodDraft(open: open ?? this.open, close: close ?? this.close);
  }
}

class _OperatingHoursDaySheet extends StatefulWidget {
  const _OperatingHoursDaySheet({
    required this.hours,
    required this.initialDays,
  });

  final StoreOperatingHours hours;
  final List<String> initialDays;

  @override
  State<_OperatingHoursDaySheet> createState() =>
      _OperatingHoursDaySheetState();
}

class _OperatingHoursDaySheetState extends State<_OperatingHoursDaySheet> {
  late List<String> _selectedDays;
  late bool _closed;
  late List<_PeriodDraft> _periods;
  String? _error;

  @override
  void initState() {
    super.initState();
    _selectedDays = [...widget.initialDays];
    Map<String, String>? seed;
    for (final day in widget.initialDays) {
      final value = widget.hours[day];
      if (value != null) {
        seed = value;
        break;
      }
    }
    _closed = seed == null;
    _periods = _periodsFrom(seed);
  }

  List<_PeriodDraft> _periodsFrom(Map<String, String>? hours) {
    final windows = storeDayWindows(hours);
    if (windows.isEmpty) {
      return const [
        _PeriodDraft(open: storeDefaultOpen, close: storeDefaultClose),
      ];
    }
    return [
      for (final window in windows)
        _PeriodDraft(open: window.open, close: window.close),
    ];
  }

  void _toggleDay(String day) {
    setState(() {
      if (_selectedDays.contains(day)) {
        if (_selectedDays.length > 1) {
          _selectedDays = _selectedDays.where((value) => value != day).toList();
        }
      } else {
        _selectedDays = [..._selectedDays, day];
      }
      _error = null;
    });
  }

  Future<void> _pickTime(int index, bool opening) async {
    final period = _periods[index];
    final current = opening ? period.open : period.close;
    final initial = _parseTime(current) ?? const TimeOfDay(hour: 11, minute: 0);
    final picked = await showTimePicker(
      context: context,
      initialTime: initial,
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: false),
        child: child!,
      ),
    );
    if (picked == null || !mounted) return;

    setState(() {
      final value = _formatTime(picked);
      _periods = [
        for (var i = 0; i < _periods.length; i++)
          i == index
              ? _periods[i].copyWith(
                  open: opening ? value : null,
                  close: opening ? null : value,
                )
              : _periods[i],
      ];
      _error = null;
    });
  }

  bool get _canAddPeriod {
    if (_closed || _periods.length >= 2) return false;
    return storeSecondWindowAfter(_periods.first.close) != null;
  }

  void _addPeriod() {
    if (!_canAddPeriod) return;
    final suggested = storeSecondWindowAfter(_periods.first.close);
    if (suggested == null) return;
    setState(() {
      _periods = [
        ..._periods,
        _PeriodDraft(open: suggested['open2']!, close: suggested['close2']!),
      ];
      _error = null;
    });
  }

  void _removePeriod(int index) {
    if (index == 0) return;
    setState(() {
      _periods = [
        for (var i = 0; i < _periods.length; i++)
          if (i != index) _periods[i],
      ];
      _error = null;
    });
  }

  Map<String, String>? _draftHours() {
    if (_closed) return null;
    final first = _periods.first;
    return {
      'open': first.open,
      'close': first.close,
      if (_periods.length > 1) ...{
        'open2': _periods[1].open,
        'close2': _periods[1].close,
      },
    };
  }

  void _apply() {
    if (_selectedDays.isEmpty) {
      setState(() => _error = 'Select at least one day.');
      return;
    }
    final hours = _draftHours();
    final problem = validateStoreDayHours(hours);
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    Navigator.of(
      context,
    ).pop(StoreDayHoursUpdate(days: [..._selectedDays], hours: hours));
  }

  TimeOfDay? _parseTime(String value) {
    if (!isValidStoreTime(value)) return null;
    final parts = value.split(':');
    return TimeOfDay(hour: int.parse(parts[0]), minute: int.parse(parts[1]));
  }

  String _formatTime(TimeOfDay time) {
    return '${time.hour.toString().padLeft(2, '0')}:'
        '${time.minute.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.92,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 10, 20, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 44,
                  height: 4,
                  decoration: BoxDecoration(
                    color: AppColors.of(context).borderStrong,
                    borderRadius: AppRadii.pillRadius,
                  ),
                ),
              ),
              const SizedBox(height: 14),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Select days & time',
                          style: theme.textTheme.titleLarge,
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Choose the days, then set the same service periods '
                          'for each one.',
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: AppColors.of(context).muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    tooltip: 'Close',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Text(
                'Days',
                style: theme.textTheme.labelSmall?.copyWith(
                  color: AppColors.of(context).muted,
                  letterSpacing: 1.1,
                ),
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final day in storeOperatingDayKeys)
                    _DayCircle(
                      key: Key('operating-hours-sheet-day-$day'),
                      letter: storeDayLetters[day]!,
                      label: storeDayLabels[day]!,
                      selected: _selectedDays.contains(day),
                      onTap: () => _toggleDay(day),
                    ),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                _selectedDays.length == 1
                    ? storeDayLabels[_selectedDays.first]!
                    : '${_selectedDays.length} days selected',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.of(context).muted,
                ),
              ),
              const SizedBox(height: 16),
              Material(
                color: AppColors.of(context).surface2,
                clipBehavior: Clip.antiAlias,
                shape: RoundedRectangleBorder(
                  borderRadius: AppRadii.lgRadius,
                  side: BorderSide(color: AppColors.of(context).border),
                ),
                child: SwitchListTile.adaptive(
                  key: const Key('operating-hours-closed'),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                  title: const Text('Closed all day'),
                  subtitle: const Text('No orders on the selected days'),
                  value: _closed,
                  onChanged: (value) {
                    setState(() {
                      _closed = value;
                      _error = null;
                    });
                  },
                ),
              ),
              if (!_closed) ...[
                const SizedBox(height: 16),
                for (var index = 0; index < _periods.length; index++) ...[
                  _buildPeriod(theme, index),
                  if (index < _periods.length - 1) const SizedBox(height: 10),
                ],
                const SizedBox(height: 4),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    key: const Key('operating-hours-add-period'),
                    onPressed: _canAddPeriod ? _addPeriod : null,
                    icon: const Icon(Icons.add, size: 18),
                    label: Text(
                      _periods.length >= 2
                          ? 'Two periods is the maximum'
                          : 'Add another period',
                    ),
                  ),
                ),
                if (!_canAddPeriod && _periods.length < 2)
                  Text(
                    'The first period must close before 11:00 PM to add '
                    'another.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: AppColors.of(context).muted,
                    ),
                  ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 14),
                _InlineError(message: _error!),
              ],
              const SizedBox(height: 22),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () => Navigator.of(context).pop(),
                      child: const Text('Cancel'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: FilledButton(
                      key: const Key('operating-hours-apply'),
                      onPressed: _apply,
                      child: Text(
                        _selectedDays.length == 1
                            ? 'Apply to ${storeDayLabels[_selectedDays.first]}'
                            : 'Apply to ${_selectedDays.length} days',
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildPeriod(ThemeData theme, int index) {
    final period = _periods[index];
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppColors.of(context).surface2,
        borderRadius: AppRadii.lgRadius,
        border: Border.all(color: AppColors.of(context).border),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 8, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    index == 0 ? 'Service period' : 'Second period',
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: AppColors.of(context).muted,
                      letterSpacing: 0.4,
                    ),
                  ),
                ),
                if (index > 0)
                  IconButton(
                    key: Key('operating-hours-remove-period-$index'),
                    tooltip: 'Remove second period',
                    onPressed: () => _removePeriod(index),
                    icon: const Icon(Icons.delete_outline, size: 20),
                  ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _TimeButton(
                    key: Key('operating-hours-open-$index'),
                    label: 'Opens',
                    value: formatStoreTime12h(period.open),
                    onTap: () => _pickTime(index, true),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _TimeButton(
                    key: Key('operating-hours-close-$index'),
                    label: 'Closes',
                    value: formatStoreTime12h(period.close),
                    onTap: () => _pickTime(index, false),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _DayCircle extends StatelessWidget {
  const _DayCircle({
    super.key,
    required this.letter,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String letter;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: InkWell(
        onTap: onTap,
        customBorder: const CircleBorder(),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 150),
          width: 42,
          height: 42,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: selected
                ? AppColors.of(context).accent
                : AppColors.of(context).surface2,
            border: Border.all(
              color: selected
                  ? AppColors.of(context).accent
                  : AppColors.of(context).borderStrong,
            ),
          ),
          child: Text(
            letter,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: selected
                  ? AppColors.of(context).onAccent
                  : AppColors.of(context).muted,
            ),
          ),
        ),
      ),
    );
  }
}

class _TimeButton extends StatelessWidget {
  const _TimeButton({
    super.key,
    required this.label,
    required this.value,
    required this.onTap,
  });

  final String label;
  final String value;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: AppRadii.mdRadius,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: AppColors.of(context).surface,
          borderRadius: AppRadii.mdRadius,
          border: Border.all(color: AppColors.of(context).border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: theme.textTheme.bodySmall?.copyWith(
                color: AppColors.of(context).muted,
              ),
            ),
            const SizedBox(height: 2),
            Row(
              children: [
                Expanded(child: Text(value, style: theme.textTheme.titleSmall)),
                Icon(
                  Icons.schedule,
                  size: 16,
                  color: AppColors.of(context).muted,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _InlineError extends StatelessWidget {
  const _InlineError({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.of(context).dangerSoft,
        borderRadius: AppRadii.mdRadius,
        border: Border.all(
          color: AppColors.of(context).danger.withValues(alpha: 0.35),
        ),
      ),
      child: Text(
        message,
        style: Theme.of(context).textTheme.bodySmall?.copyWith(
          color: AppColors.of(context).dangerText,
        ),
      ),
    );
  }
}
