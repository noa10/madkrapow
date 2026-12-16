import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_merchant/app.dart';
import 'package:madkrapow_merchant/config/routes.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/core/services/update/github_updater.dart';
import 'package:madkrapow_merchant/core/services/update/update_providers.dart';
import 'package:madkrapow_merchant/core/services/update/update_settings_service.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/pos/providers/offline_pos_providers.dart';
import 'package:madkrapow_merchant/features/pos/providers/pos_providers.dart';
import 'package:madkrapow_merchant/features/promos/presentation/screens/placeholder_more_screen.dart';
import 'package:madkrapow_merchant/features/settings/presentation/screens/appearance_screen.dart';
import 'package:madkrapow_merchant/features/settings/providers/appearance_provider.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';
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

class _DelayedPreferences extends Fake implements SharedPreferences {
  final requested = <String>[];
  final completions = <Completer<bool>>[];
  String? saved = 'system';

  @override
  Object? get(String key) => saved;

  @override
  Future<bool> setString(String key, String value) async {
    expect(key, AppThemePreference.storageKey);
    requested.add(value);
    final result = Completer<bool>();
    completions.add(result);
    final success = await result.future;
    if (success) saved = value;
    return success;
  }
}

void main() {
  test('rapid writes serialize and the last choice survives restart', () async {
    final prefs = _DelayedPreferences();
    final container = ProviderContainer(
      overrides: [appearancePreferencesProvider.overrideWithValue(prefs)],
    );
    addTearDown(container.dispose);
    final notifier = container.read(merchantAppearanceProvider.notifier);
    expect(
      container.read(merchantAppearanceProvider),
      AppThemePreference.system,
    );

    final dark = notifier.select(AppThemePreference.dark);
    final light = notifier.select(AppThemePreference.light);
    expect(
      container.read(merchantAppearanceProvider),
      AppThemePreference.light,
    );
    await Future<void>.delayed(Duration.zero);
    expect(prefs.requested, ['dark']);
    prefs.completions.first.complete(true);
    await dark;
    await Future<void>.delayed(Duration.zero);
    expect(prefs.requested, ['dark', 'light']);
    prefs.completions.last.complete(true);
    await light;

    final reopened = ProviderContainer(
      overrides: [appearancePreferencesProvider.overrideWithValue(prefs)],
    );
    addTearDown(reopened.dispose);
    expect(reopened.read(merchantAppearanceProvider), AppThemePreference.light);
  });

  test('a failed latest write restores the previous saved choice', () async {
    final prefs = _DelayedPreferences();
    final container = ProviderContainer(
      overrides: [appearancePreferencesProvider.overrideWithValue(prefs)],
    );
    addTearDown(container.dispose);
    final notifier = container.read(merchantAppearanceProvider.notifier);
    final pending = notifier.select(AppThemePreference.dark);
    final failure = expectLater(pending, throwsStateError);
    await Future<void>.delayed(Duration.zero);
    prefs.completions.single.complete(false);
    await failure;
    expect(
      container.read(merchantAppearanceProvider),
      AppThemePreference.system,
    );
  });

  testWidgets('quick toggle preserves Merchant router, POS draft and worker', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    PackageInfo.setMockInitialValues(
      appName: 'Merchant fixture',
      packageName: 'fixture.invalid',
      version: '1.0.0',
      buildNumber: '1',
      buildSignature: '',
    );
    tester.view.physicalSize = const Size(800, 1050);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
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
          path: AppRoutes.more,
          builder: (_, _) => const Scaffold(body: PlaceholderMoreScreen()),
        ),
        GoRoute(
          path: AppRoutes.appearance,
          builder: (_, _) => const AppearanceScreen(),
        ),
      ],
    );
    addTearDown(router.dispose);
    final container = ProviderContainer(
      overrides: [
        routerProvider.overrideWithValue(router),
        appearancePreferencesProvider.overrideWithValue(prefs),
        staffRoleProvider.overrideWithValue(StaffRole.cashier),
        isAdminProvider.overrideWithValue(false),
        canManageStaffProvider.overrideWithValue(false),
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

    unawaited(router.push<void>(AppRoutes.more));
    await tester.pumpAndSettle();
    expect(find.byType(AppAppearanceToggle), findsOneWidget);
    expect(find.text('System'), findsNothing);
    expect(
      find.text('Settings'),
      findsNothing,
    ); // Store admin route not exposed.

    await tester.tap(find.byTooltip('Switch to dark mode'));
    await tester.pump();
    expect(brightnessAt('More'), Brightness.dark);
    await tester.tap(find.byTooltip('Switch to light mode'));
    await tester.pump();
    expect(brightnessAt('More'), Brightness.light);
    await tester.pumpAndSettle();
    expect(prefs.getString(AppThemePreference.storageKey), 'light');

    await tester.tap(find.text('Appearance settings'));
    await tester.pumpAndSettle();
    expect(find.byType(AppAppearanceToggle), findsNothing);
    for (final label in ['Light', 'Dark', 'System']) {
      expect(find.text(label), findsOneWidget);
    }
    await tester.tap(find.text('System'));
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance settings'), Brightness.dark);
    dispatcher.platformBrightnessTestValue = Brightness.light;
    await tester.pumpAndSettle();
    expect(brightnessAt('Appearance settings'), Brightness.light);
    expect(prefs.getString(AppThemePreference.storageKey), 'system');

    router.pop();
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Switch to dark mode'));
    await tester.pumpAndSettle();
    expect(brightnessAt('More'), Brightness.dark);
    expect(prefs.getString(AppThemePreference.storageKey), 'dark');

    // Re-enter System, this time while the platform is dark. The sun commits
    // explicit Light, even though the platform is still dark.
    dispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.tap(find.text('Appearance settings'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('System'));
    await tester.pumpAndSettle();
    router.pop();
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Switch to light mode'));
    await tester.pumpAndSettle();
    expect(brightnessAt('More'), Brightness.light);
    dispatcher.platformBrightnessTestValue = Brightness.light;
    await tester.pump();
    dispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.pump();
    expect(brightnessAt('More'), Brightness.light);
    expect(prefs.getString(AppThemePreference.storageKey), 'light');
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
    expect(reopened.read(merchantAppearanceProvider), AppThemePreference.light);
  });
}
