import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../providers/settings_providers.dart';

/// Edits the storefront notice bar that scrolls above the web and mobile
/// storefronts. Mirrors the web admin card at
/// `apps/web/src/components/admin/settings/NoticeBarSettingsCard.tsx` and
/// writes the same `store_branding.notice_*` columns.
class NoticeBarSettingsCard extends ConsumerStatefulWidget {
  const NoticeBarSettingsCard({super.key});

  @override
  ConsumerState<NoticeBarSettingsCard> createState() =>
      _NoticeBarSettingsCardState();
}

class _NoticeBarSettingsCardState extends ConsumerState<NoticeBarSettingsCard> {
  static const _bgPresets = [
    '#00B14F',
    '#E23744',
    '#F2A03D',
    '#1A1A1A',
    '#FFFFFF',
    '#0F52BA',
  ];
  static const _textPresets = ['#FFFFFF', '#000000', '#FFE066'];

  late final TextEditingController _textController;
  late final TextEditingController _bgController;
  late final TextEditingController _textColorController;

  /// Last value loaded from (or written to) the database.
  NoticeSettings? _saved;

  bool _enabled = false;
  int _speedSeconds = NoticeSettings.defaultSpeedSeconds;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final initial = ref.read(noticeSettingsProvider).valueOrNull;
    _textController = TextEditingController(
      text: initial?.text ?? NoticeSettings.defaultText,
    );
    _bgController = TextEditingController(
      text: initial?.bgColor ?? NoticeSettings.defaultBgColor,
    );
    _textColorController = TextEditingController(
      text: initial?.textColor ?? NoticeSettings.defaultTextColor,
    );
    if (initial != null) _seed(initial);

    // Adopt the stored value on first load and after our own save, but never
    // overwrite edits the user has already started.
    ref.listenManual(noticeSettingsProvider, (_, next) {
      final value = next.valueOrNull;
      if (value == null) return;
      if (_saved != null && value != _saved) return;
      setState(() => _seed(value));
    });
  }

  @override
  void dispose() {
    _textController.dispose();
    _bgController.dispose();
    _textColorController.dispose();
    super.dispose();
  }

  void _seed(NoticeSettings value) {
    _saved = value;
    _enabled = value.enabled;
    _speedSeconds = value.speedSeconds;
    _textController.text = value.text;
    _bgController.text = value.bgColor;
    _textColorController.text = value.textColor;
  }

  NoticeSettings _form() {
    final trimmed = _textController.text.trim();
    // Build through copyWith so the colors and speed are normalized the same
    // way a read of the row is — otherwise the stored value differs from the
    // one we seeded and the card never adopts a refetch after saving.
    return NoticeSettings(
      enabled: _enabled,
      text: trimmed.isEmpty
          ? (_saved?.text ?? NoticeSettings.defaultText)
          : trimmed,
      speedSeconds: _speedSeconds,
      bgColor: _bgController.text,
      textColor: _textColorController.text,
    ).copyWith();
  }

  bool get _dirty {
    final saved = _saved;
    return saved != null && _form().diffColumns(saved).isNotEmpty;
  }

  bool get _canSave =>
      _saved != null &&
      !_saving &&
      _textController.text.trim().isNotEmpty &&
      _dirty;

  Future<void> _save() async {
    final saved = _saved;
    if (saved == null) return;
    final current = _form();
    setState(() => _saving = true);
    try {
      await ref
          .read(settingsRepositoryProvider)
          .updateNoticeSettings(current, saved);
      if (!mounted) return;
      setState(() => _seed(current));
      ref.invalidate(noticeSettingsProvider);
      _showMessage('Notice bar saved');
    } catch (_) {
      if (!mounted) return;
      _showMessage('Could not save the notice bar. Please try again.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  void _showMessage(String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(noticeSettingsProvider);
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
                        'Storefront notice bar',
                        style: theme.textTheme.titleMedium,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Scrolling message at the top of the web and mobile '
                        'storefronts.',
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
                Switch(
                  value: _enabled,
                  onChanged: _saved == null || _saving
                      ? null
                      : (value) => setState(() => _enabled = value),
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (async.hasError && _saved == null)
              _LoadError(onRetry: () => ref.invalidate(noticeSettingsProvider))
            else if (_saved == null)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Center(child: CircularProgressIndicator()),
              )
            else ...[
              _buildPreview(),
              const SizedBox(height: 16),
              TextField(
                key: const Key('notice-message-field'),
                controller: _textController,
                enabled: !_saving,
                maxLength: NoticeSettings.maxTextLength,
                maxLines: 2,
                minLines: 1,
                textCapitalization: TextCapitalization.sentences,
                decoration: const InputDecoration(
                  labelText: 'Message',
                  hintText: 'Free delivery over RM 30',
                  border: OutlineInputBorder(),
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 8),
              Text(
                'Scroll speed — one full loop every ${_speedSeconds}s',
                style: theme.textTheme.bodySmall,
              ),
              Slider(
                value: _speedSeconds
                    .clamp(
                      NoticeSettings.minSpeedSeconds,
                      NoticeSettings.maxSpeedSeconds,
                    )
                    .toDouble(),
                min: NoticeSettings.minSpeedSeconds.toDouble(),
                max: NoticeSettings.maxSpeedSeconds.toDouble(),
                divisions:
                    NoticeSettings.maxSpeedSeconds -
                    NoticeSettings.minSpeedSeconds,
                label: '${_speedSeconds}s',
                onChanged: _saving
                    ? null
                    : (value) => setState(() => _speedSeconds = value.round()),
              ),
              const SizedBox(height: 8),
              _HexColorField(
                label: 'Background',
                controller: _bgController,
                presets: _bgPresets,
                enabled: !_saving,
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 12),
              _HexColorField(
                label: 'Text',
                controller: _textColorController,
                presets: _textPresets,
                enabled: !_saving,
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  if (_dirty)
                    TextButton(
                      onPressed: _saving
                          ? null
                          : () => setState(() => _seed(_saved!)),
                      child: const Text('Reset'),
                    ),
                  const SizedBox(width: 8),
                  FilledButton(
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

  Widget _buildPreview() {
    final form = _form();
    final background =
        noticeColorFromHex(form.bgColor) ?? const Color(0xFF00B14F);
    final textColor = noticeColorFromHex(form.textColor) ?? Colors.white;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Preview', style: Theme.of(context).textTheme.labelMedium),
        const SizedBox(height: 8),
        ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Opacity(
            opacity: _enabled ? 1 : 0.45,
            child: NoticeMarquee(
              text: form.text,
              speedSeconds: form.speedSeconds,
              backgroundColor: background,
              textColor: textColor,
            ),
          ),
        ),
      ],
    );
  }
}

class _HexColorField extends StatelessWidget {
  const _HexColorField({
    required this.label,
    required this.controller,
    required this.presets,
    required this.enabled,
    required this.onChanged,
  });

  final String label;
  final TextEditingController controller;
  final List<String> presets;
  final bool enabled;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextField(
          key: Key('notice-${label.toLowerCase()}-color-field'),
          controller: controller,
          enabled: enabled,
          maxLength: 7,
          decoration: InputDecoration(
            labelText: '$label colour',
            hintText: '#RRGGBB',
            border: const OutlineInputBorder(),
            isDense: true,
            counterText: '',
          ),
          onChanged: onChanged,
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          children: [
            for (final preset in presets)
              Semantics(
                label: '$label preset $preset',
                button: true,
                child: InkWell(
                  borderRadius: BorderRadius.circular(16),
                  onTap: enabled
                      ? () {
                          controller.text = preset;
                          onChanged(preset);
                        }
                      : null,
                  child: _Swatch(color: preset),
                ),
              ),
          ],
        ),
      ],
    );
  }
}

class _Swatch extends StatelessWidget {
  const _Swatch({required this.color});

  final String color;

  @override
  Widget build(BuildContext context) {
    final resolved = noticeColorFromHex(color) ?? Colors.transparent;
    return Container(
      width: 28,
      height: 28,
      decoration: BoxDecoration(
        color: resolved,
        shape: BoxShape.circle,
        border: Border.all(color: Theme.of(context).dividerColor),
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
        const Expanded(child: Text('Could not load the notice settings')),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ],
    );
  }
}
