import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

double _contrast(Color a, Color b) {
  final x = a.computeLuminance();
  final y = b.computeLuminance();
  return x > y ? (x + .05) / (y + .05) : (y + .05) / (x + .05);
}

void main() {
  test('stored appearance is explicit and defaults to Light', () {
    expect(AppThemePreference.fromStorage(null), AppThemePreference.light);
    expect(AppThemePreference.fromStorage('unknown'), AppThemePreference.light);
    for (final choice in AppThemePreference.values) {
      expect(AppThemePreference.fromStorage(choice.name), choice);
    }
    expect(AppThemePreference.light.themeMode, ThemeMode.light);
    expect(AppThemePreference.dark.themeMode, ThemeMode.dark);
    expect(AppThemePreference.system.themeMode, ThemeMode.system);
  });

  test('Light uses warm brand tokens and readable semantic colors', () {
    final light = AppTheme.lightTheme;
    expect(light.brightness, Brightness.light);
    expect(light.scaffoldBackgroundColor, const Color(0xFFFAF7F2));
    expect(light.colorScheme.surface, Colors.white);
    expect(light.colorScheme.onSurface, const Color(0xFF251B18));
    expect(light.colorScheme.onSurfaceVariant, const Color(0xFF665650));
    expect(light.colorScheme.primary, const Color(0xFFC51F42));
    expect(light.colorScheme.onPrimary, Colors.white);
    expect(light.textTheme.bodyMedium?.color, light.colorScheme.onSurface);
    expect(
      _contrast(light.colorScheme.primary, Colors.white),
      greaterThan(4.5),
    );
    for (final status in [
      'pending',
      'paid',
      'accepted',
      'preparing',
      'ready',
      'picked_up',
      'delivered',
      'cancelled',
      'unknown',
    ]) {
      final tone = AppStatusColors.of(status, brightness: Brightness.light);
      expect(_contrast(tone.foreground, tone.background), greaterThan(4.5));
    }
  });

  testWidgets('shared controls resolve themed colors, preserving Dark', (
    tester,
  ) async {
    for (final theme in [AppTheme.lightTheme, AppTheme.darkTheme]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: const Scaffold(
            body: Column(
              children: [
                AppPriceText('RM 12.50'),
                StatusPill(status: 'ready'),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final actual = tester.widget<Text>(find.text('RM 12.50')).style?.color;
      final palette = AppColors.forBrightness(theme.brightness);
      expect(actual, palette.emberText);
    }
    expect(AppTheme.darkTheme.scaffoldBackgroundColor, AppColors.background);
    expect(
      AppTheme.darkTheme.textTheme.bodyMedium?.color,
      AppColors.foreground,
    );
    expect(AppTheme.darkTheme.colorScheme.primary, AppColors.accent);
    expect(
      AppStatusColors.of('ready', brightness: Brightness.dark).foreground,
      AppColors.herbText,
    );
  });
}
