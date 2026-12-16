/// Compatibility re-export. The canonical theme now lives in the shared
/// `madkrapow_ui` package so the customer and merchant apps cannot drift.
library;

import 'package:flutter/material.dart';

export 'package:madkrapow_ui/madkrapow_ui.dart' show AppTheme;

extension CustomerThemeText on ThemeData {
  /// Keep the original dark opacity. Light uses the approved muted ink instead
  /// of blending small, meaningful text towards the cream/white surface.
  Color supportingText({required double darkAlpha}) =>
      brightness == Brightness.dark
      ? colorScheme.onSurface.withValues(alpha: darkAlpha)
      : colorScheme.onSurfaceVariant;
}
