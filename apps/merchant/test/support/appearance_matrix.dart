import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

ThemeData? _activeTheme;

/// Explicit fixtures: MaterialApp() alone would silently test only default
/// platform appearance, not the two themes shipped by Merchant.
ThemeData get merchantFixtureTheme =>
    _activeTheme ?? (throw StateError('Use testUITheme for this fixture.'));

void testUITheme(String description, WidgetTesterCallback callback) {
  for (final theme in [AppTheme.lightTheme, AppTheme.darkTheme]) {
    testWidgets('${theme.brightness.name}: $description', (tester) async {
      _activeTheme = theme;
      try {
        await callback(tester);
      } finally {
        _activeTheme = null;
      }
    });
  }
}
