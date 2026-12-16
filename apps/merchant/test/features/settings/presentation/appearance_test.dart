import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_merchant/app.dart';
import 'package:madkrapow_merchant/core/services/update/github_updater.dart';
import 'package:madkrapow_merchant/core/services/update/update_providers.dart';
import 'package:madkrapow_merchant/core/services/update/update_settings_service.dart';
import 'package:madkrapow_merchant/features/pos/providers/offline_pos_providers.dart';
import 'package:madkrapow_merchant/features/pos/providers/pos_providers.dart';
import 'package:madkrapow_merchant/features/settings/presentation/screens/appearance_screen.dart';
import 'package:madkrapow_merchant/features/settings/providers/appearance_provider.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

// No backend or platform methods are reachable in this lifecycle test.
class _NoUpdater extends Fake implements GithubUpdater {
  @override
  void dispose() {}

  @override
  Future<void> initDownloader() async {}
  @override
  Future<void> cleanupOldApks() async {}
  @override
  Future<UpdateCheckResult> check({bool force = false}) async =>
      const UpdateCheckResult(status: UpdateCheckStatus.skipped);
}

void main() {
  testWidgets('actual Merchant root keeps its router, POS draft and worker', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final dispatcher = tester.platformDispatcher;
    dispatcher.platformBrightnessTestValue = Brightness.dark;
    addTearDown(dispatcher.clearPlatformBrightnessTestValue);
    var workerStarts = 0;
    final router = GoRouter(
      initialLocation: '/pos-preview',
      routes: [
        GoRoute(
          path: '/pos-preview',
          builder: (_, _) => const Scaffold(body: Text('POS draft screen')),
        ),
        GoRoute(
          path: '/appearance',
          builder: (_, _) => const AppearanceScreen(),
        ),
      ],
    );
    addTearDown(router.dispose);
    final container = ProviderContainer(
      overrides: [
        routerProvider.overrideWithValue(router),
        appearancePreferencesProvider.overrideWithValue(prefs),
        offlinePosWorkerProvider.overrideWith((ref) {
          workerStarts++;
        }),
        updateSettingsProvider.overrideWithValue(UpdateSettingsService(prefs)),
        githubUpdaterProvider.overrideWithValue(_NoUpdater()),
      ],
    );
    addTearDown(container.dispose);
    container.read(posSaleProvider.notifier).setOrderNotes('Retain this draft');

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MerchantApp(),
      ),
    );
    await tester.pumpAndSettle();
    Brightness brightnessAt(String text) =>
        Theme.of(tester.element(find.text(text).first)).brightness;
    expect(brightnessAt('POS draft screen'), Brightness.light);

    unawaited(router.push<void>('/appearance'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance'), Brightness.dark);
    expect(prefs.getString(AppThemePreference.storageKey), 'dark');
    dispatcher.platformBrightnessTestValue = Brightness.light;
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance'), Brightness.dark);

    await tester.tap(find.text('System'));
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance'), Brightness.light);
    dispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance'), Brightness.dark);
    expect(workerStarts, 1);
    expect(container.read(routerProvider), same(router));

    router.pop();
    await tester.pumpAndSettle();
    expect(find.text('POS draft screen'), findsOneWidget);
    expect(container.read(posSaleProvider).orderNotes, 'Retain this draft');

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 4));
    final reopened = ProviderContainer(
      overrides: [appearancePreferencesProvider.overrideWithValue(prefs)],
    );
    addTearDown(reopened.dispose);
    expect(
      reopened.read(merchantAppearanceProvider),
      AppThemePreference.system,
    );
  });
}
