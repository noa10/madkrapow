/// Storefront notice-bar settings, shared by the mobile storefront and the
/// merchant settings screen.
///
/// The web source of truth lives in `apps/web/src/lib/storefront/notice.ts`;
/// keep the defaults, bounds and normalization rules here aligned with it.
/// This file is pure Dart (no Flutter imports) so it can be tested without a
/// widget binding.
class NoticeSettings {
  const NoticeSettings({
    required this.enabled,
    required this.text,
    required this.speedSeconds,
    required this.bgColor,
    required this.textColor,
  });

  /// Whether the bar is shown above the storefront.
  final bool enabled;

  /// Marquee copy, 1–[maxTextLength] characters.
  final String text;

  /// Seconds for one full marquee loop.
  final int speedSeconds;

  /// Bar background, `#rrggbb` (normalized to upper case).
  final String bgColor;

  /// Marquee text color, `#rrggbb` (normalized to upper case).
  final String textColor;

  static const int minSpeedSeconds = 5;
  static const int maxSpeedSeconds = 120;
  static const int defaultSpeedSeconds = 24;
  static const int maxTextLength = 200;

  /// Bar height in logical pixels, matching the web notice bar.
  static const double barHeight = 32;

  static const String defaultBgColor = '#00B14F';
  static const String defaultTextColor = '#FFFFFF';

  static const String defaultText =
      'Fresh Thai street food, cooked to order — order now for pickup or '
      'delivery';

  /// The disabled fallback used before settings load or on older schemas.
  static const NoticeSettings disabled = NoticeSettings(
    enabled: false,
    text: defaultText,
    speedSeconds: defaultSpeedSeconds,
    bgColor: defaultBgColor,
    textColor: defaultTextColor,
  );

  /// Columns read, written and pushed by realtime.
  static const List<String> columns = [
    'notice_enabled',
    'notice_text',
    'notice_speed_seconds',
    'notice_bg_color',
    'notice_text_color',
  ];

  /// Parses a `store_branding` row. Missing columns (an app built before the
  /// notice migration) read as [disabled] rather than throwing.
  factory NoticeSettings.fromRow(Map<String, dynamic>? row) {
    if (row == null) return disabled;

    final rawText = row['notice_text'] is String
        ? (row['notice_text'] as String).trim()
        : '';
    final enabled = row['notice_enabled'] == true && rawText.isNotEmpty;

    return NoticeSettings(
      enabled: enabled,
      text: _normalizeText(rawText),
      speedSeconds: clampSpeed(row['notice_speed_seconds']),
      bgColor: normalizeHexColor(row['notice_bg_color'], defaultBgColor),
      textColor: normalizeHexColor(row['notice_text_color'], defaultTextColor),
    );
  }

  /// Clamps a speed into [minSpeedSeconds]–[maxSpeedSeconds]; non-numeric
  /// values fall back to [defaultSpeedSeconds].
  static int clampSpeed(Object? value) {
    final speed = switch (value) {
      final int v => v,
      final num v => v.round(),
      final String v => int.tryParse(v.trim()),
      _ => null,
    };
    if (speed == null) return defaultSpeedSeconds;
    return speed.clamp(minSpeedSeconds, maxSpeedSeconds);
  }

  /// Expands `#rgb` to `#rrggbb` and upper-cases valid colors; anything else
  /// becomes [fallback].
  static String normalizeHexColor(Object? value, String fallback) {
    if (value is! String) return fallback;
    final hex = value.trim().replaceFirst('#', '');
    if (!RegExp(r'^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$').hasMatch(hex)) {
      return fallback;
    }
    final expanded = hex.length == 3
        ? hex.split('').map((c) => '$c$c').join()
        : hex;
    return '#${expanded.toUpperCase()}';
  }

  /// Truncates over-long copy and substitutes the default for blank or
  /// non-string values.
  static String _normalizeText(Object? value) {
    if (value is! String) return defaultText;
    final trimmed = value.trim();
    if (trimmed.isEmpty) return defaultText;
    if (trimmed.length <= maxTextLength) return trimmed;
    // Never cut a UTF-16 surrogate pair in half — that would leave a lone
    // surrogate as the final character.
    var end = maxTextLength;
    final code = trimmed.codeUnitAt(end - 1);
    if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
    return trimmed.substring(0, end);
  }

  /// Whether the storefront should render the bar.
  bool get isShown => enabled && text.trim().isNotEmpty;

  /// Snake-case column map for a full `store_branding` write.
  Map<String, dynamic> toColumns() => {
    'notice_enabled': enabled,
    'notice_text': text,
    'notice_speed_seconds': speedSeconds,
    'notice_bg_color': bgColor,
    'notice_text_color': textColor,
  };

  /// The subset of [toColumns] that differs from [saved], so an editor never
  /// clobbers columns it did not touch (and never triggers a redundant write).
  Map<String, dynamic> diffColumns(NoticeSettings saved) {
    final current = toColumns();
    final previous = saved.toColumns();
    return {
      for (final entry in current.entries)
        if (previous[entry.key] != entry.value) entry.key: entry.value,
    };
  }

  NoticeSettings copyWith({
    bool? enabled,
    String? text,
    int? speedSeconds,
    String? bgColor,
    String? textColor,
  }) {
    return NoticeSettings(
      enabled: enabled ?? this.enabled,
      text: text ?? this.text,
      speedSeconds: clampSpeed(speedSeconds ?? this.speedSeconds),
      bgColor: normalizeHexColor(bgColor ?? this.bgColor, this.bgColor),
      textColor: normalizeHexColor(textColor ?? this.textColor, this.textColor),
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is NoticeSettings &&
          other.enabled == enabled &&
          other.text == text &&
          other.speedSeconds == speedSeconds &&
          other.bgColor == bgColor &&
          other.textColor == textColor;

  @override
  int get hashCode =>
      Object.hash(enabled, text, speedSeconds, bgColor, textColor);

  @override
  String toString() =>
      'NoticeSettings(enabled: $enabled, text: "$text", '
      'speedSeconds: $speedSeconds, bgColor: $bgColor, textColor: $textColor)';
}
