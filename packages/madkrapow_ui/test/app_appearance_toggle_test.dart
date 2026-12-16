import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

void main() {
  testWidgets('one labeled icon emits the opposite resolved appearance', (
    tester,
  ) async {
    final choices = <AppThemePreference>[];
    final semantics = tester.ensureSemantics();
    try {
      final dispatcher = tester.platformDispatcher;
      dispatcher.platformBrightnessTestValue = Brightness.light;
      addTearDown(dispatcher.clearPlatformBrightnessTestValue);
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          darkTheme: AppTheme.darkTheme,
          themeMode: ThemeMode.system,
          themeAnimationDuration: Duration.zero,
          home: Scaffold(body: AppAppearanceToggle(onChanged: choices.add)),
        ),
      );

      expect(find.byType(IconButton), findsOneWidget);
      expect(find.byIcon(Icons.dark_mode_outlined), findsOneWidget);
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await tester.tap(find.byTooltip('Switch to dark mode'));

      dispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pump();
      expect(find.byType(IconButton), findsOneWidget);
      expect(find.byIcon(Icons.light_mode_outlined), findsOneWidget);
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await tester.tap(find.byTooltip('Switch to light mode'));
      expect(choices, [AppThemePreference.dark, AppThemePreference.light]);
      expect(find.text('System'), findsNothing);
    } finally {
      semantics.dispose();
    }
  });
}
