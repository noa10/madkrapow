import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../core/utils/auth_exceptions.dart';
import '../../data/settings_repository.dart';
import '../../providers/settings_providers.dart';
import 'operating_hours_day_sheet.dart';
import 'operating_hours_format.dart';

/// Full-screen editor for the store's weekly service hours.
///
/// Days are edited one at a time (or in groups) in a bottom sheet so the
/// weekly schedule stays easy to scan. Returns the saved hours on success.
class OperatingHoursEditorScreen extends ConsumerStatefulWidget {
  const OperatingHoursEditorScreen({
    super.key,
    required this.initialHours,
    required this.grabOwned,
    this.pending = false,
  });

  final StoreOperatingHours initialHours;
  final bool grabOwned;
  final bool pending;

  @override
  ConsumerState<OperatingHoursEditorScreen> createState() =>
      _OperatingHoursEditorScreenState();
}

class _OperatingHoursEditorScreenState
    extends ConsumerState<OperatingHoursEditorScreen> {
  late final StoreOperatingHours _saved;
  late StoreOperatingHours _draft;
  bool _saving = false;
  String? _saveError;

  @override
  void initState() {
    super.initState();
    _saved = cloneStoreOperatingHours(widget.initialHours);
    _draft = cloneStoreOperatingHours(widget.initialHours);
  }

  bool get _dirty => !storeOperatingHoursEqual(_draft, _saved);

  String? get _problem => validateStoreOperatingHours(_draft);

  bool get _canSave => _dirty && !_saving && _problem == null;

  void _applyPreset(List<String> days) {
    if (_saving) return;
    Map<String, String>? seed;
    for (final day in days) {
      final value = _draft[day];
      if (value != null) {
        seed = value;
        break;
      }
    }
    final template =
        seed ?? const {'open': storeDefaultOpen, 'close': storeDefaultClose};
    setState(() {
      _draft = {
        ..._draft,
        for (final day in days) day: Map<String, String>.from(template),
      };
      _saveError = null;
    });
  }

  Future<void> _editDay(String day) async {
    if (_saving) return;
    final update = await showOperatingHoursDaySheet(
      context,
      hours: _draft,
      selectedDays: [day],
    );
    if (update == null || !mounted) return;

    setState(() {
      _draft = {
        ..._draft,
        for (final selected in update.days)
          selected: update.hours == null
              ? null
              : Map<String, String>.from(update.hours!),
      };
      _saveError = null;
    });
  }

  Future<void> _save() async {
    if (!_canSave) return;
    final next = cloneStoreOperatingHours(_draft);
    final editorRoute = ModalRoute.of(context);
    setState(() {
      _saving = true;
      _saveError = null;
    });

    try {
      await ref.read(settingsRepositoryProvider).updateOperatingHours(next);
      if (!mounted) return;
      setState(() => _saving = false);
      final navigator = Navigator.of(context);
      if (editorRoute != null && !editorRoute.isCurrent) {
        navigator.popUntil((route) => route == editorRoute);
      }
      navigator.pop(next);
    } on AuthRequiredException catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _saveError = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _saveError =
            'Could not save business hours. Check your connection and try '
            'again.';
      });
    }
  }

  Future<void> _confirmDiscardAndClose() async {
    if (_saving) return;
    if (!_dirty) {
      Navigator.of(context).pop();
      return;
    }

    final discard = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Discard changes?'),
        content: const Text(
          'Your unsaved changes to business hours will be lost.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Keep editing'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Discard'),
          ),
        ],
      ),
    );
    if (discard == true && mounted) {
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return PopScope(
      canPop: !_saving && !_dirty,
      onPopInvokedWithResult: (didPop, result) {
        if (didPop || _saving) return;
        _confirmDiscardAndClose();
      },
      child: Scaffold(
        appBar: AppBar(
          automaticallyImplyLeading: false,
          title: const Text('Edit business hours'),
          leading: IconButton(
            tooltip: 'Close',
            onPressed: _saving ? null : _confirmDiscardAndClose,
            icon: const Icon(Icons.close),
          ),
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
          children: [
            if (widget.grabOwned) ...[
              _GrabNotice(pending: widget.pending),
              const SizedBox(height: 18),
            ],
            Text('Quick edit', style: theme.textTheme.titleSmall),
            const SizedBox(height: 4),
            Text(
              'Apply the same hours to a group of days, then fine-tune any '
              'day below.',
              style: theme.textTheme.bodySmall?.copyWith(
                color: AppColors.of(context).muted,
              ),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _PresetButton(
                  key: const Key('operating-hours-preset-all'),
                  label: 'All days',
                  onPressed: _saving
                      ? null
                      : () => _applyPreset(storeOperatingDayKeys),
                ),
                _PresetButton(
                  key: const Key('operating-hours-preset-weekdays'),
                  label: 'Mon – Fri',
                  onPressed: _saving
                      ? null
                      : () => _applyPreset(const [
                          'mon',
                          'tue',
                          'wed',
                          'thu',
                          'fri',
                        ]),
                ),
                _PresetButton(
                  key: const Key('operating-hours-preset-weekend'),
                  label: 'Sat – Sun',
                  onPressed: _saving
                      ? null
                      : () => _applyPreset(const ['sat', 'sun']),
                ),
              ],
            ),
            const SizedBox(height: 22),
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Weekly hours',
                    style: theme.textTheme.titleSmall,
                  ),
                ),
                Text(
                  'Tap a day to edit',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.of(context).muted,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Card(
              margin: EdgeInsets.zero,
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  for (
                    var index = 0;
                    index < storeOperatingDayKeys.length;
                    index++
                  ) ...[
                    _DayRow(
                      key: Key(
                        'operating-hours-day-${storeOperatingDayKeys[index]}',
                      ),
                      day: storeOperatingDayKeys[index],
                      hours: _draft[storeOperatingDayKeys[index]],
                      onTap: _saving
                          ? null
                          : () => _editDay(storeOperatingDayKeys[index]),
                    ),
                    if (index < storeOperatingDayKeys.length - 1)
                      const Divider(height: 1),
                  ],
                ],
              ),
            ),
            if (_problem != null) ...[
              const SizedBox(height: 14),
              _ErrorBanner(message: _problem!),
            ],
            if (_saveError != null) ...[
              const SizedBox(height: 14),
              _ErrorBanner(message: _saveError!),
            ],
            const SizedBox(height: 16),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.schedule,
                  size: 16,
                  color: AppColors.of(context).muted,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Times are Kuala Lumpur time. Each day can have up to '
                    'two service periods.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: AppColors.of(context).muted,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
        bottomNavigationBar: SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            decoration: BoxDecoration(
              color: AppColors.of(context).background,
              border: Border(
                top: BorderSide(color: AppColors.of(context).border),
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: _saving ? null : _confirmDiscardAndClose,
                    child: const Text('Cancel'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    key: const Key('operating-hours-save'),
                    onPressed: _canSave ? _save : null,
                    child: _saving
                        ? SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: AppColors.of(context).onAccent,
                            ),
                          )
                        : const Text('Save changes'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _PresetButton extends StatelessWidget {
  const _PresetButton({
    super.key,
    required this.label,
    required this.onPressed,
  });

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(0, 40),
        padding: const EdgeInsets.symmetric(horizontal: 14),
      ),
      child: Text(label),
    );
  }
}

class _DayRow extends StatelessWidget {
  const _DayRow({
    super.key,
    required this.day,
    required this.hours,
    required this.onTap,
  });

  final String day;
  final Map<String, String>? hours;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final closed = hours == null;

    return InkWell(
      onTap: onTap,
      child: Semantics(
        button: true,
        enabled: onTap != null,
        label: 'Edit ${storeDayLabels[day]} hours',
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          child: Row(
            children: [
              SizedBox(
                width: 82,
                child: Text(
                  storeDayLabels[day] ?? day,
                  style: theme.textTheme.bodyMedium,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  formatStoreDayHours(hours),
                  textAlign: TextAlign.right,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: closed
                        ? AppColors.of(context).dangerText
                        : AppColors.of(context).muted,
                    height: 1.45,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Icon(
                Icons.edit_outlined,
                size: 18,
                color: AppColors.of(context).muted,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _GrabNotice extends StatelessWidget {
  const _GrabNotice({required this.pending});

  final bool pending;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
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
                  ? 'A change is already waiting for Grab to accept it. '
                        'Saving again replaces that pending change.'
                  : 'GrabFood controls this schedule right now. Your changes '
                        'are sent to Grab; customers keep the current hours '
                        'until Grab accepts them.',
              style: theme.textTheme.bodySmall?.copyWith(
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

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({required this.message});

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
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.error_outline,
            size: 18,
            color: AppColors.of(context).dangerText,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: AppColors.of(context).dangerText,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
