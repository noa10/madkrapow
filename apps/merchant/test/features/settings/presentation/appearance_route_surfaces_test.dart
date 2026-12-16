import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/services/update/github_updater.dart';
import 'package:madkrapow_merchant/core/services/update/update_providers.dart';
import 'package:madkrapow_merchant/core/services/update/update_settings_service.dart';
import 'package:madkrapow_merchant/features/analytics/data/sales_reports_repository.dart';
import 'package:madkrapow_merchant/features/analytics/presentation/screens/sales_reports_screen.dart';
import 'package:madkrapow_merchant/features/analytics/providers/sales_reports_providers.dart';
import 'package:madkrapow_merchant/features/auth/presentation/screens/admin_sign_in_screen.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/employees/presentation/screens/employee_list_screen.dart';
import 'package:madkrapow_merchant/features/employees/providers/employee_providers.dart';
import 'package:madkrapow_merchant/features/menu/data/menu_repository.dart';
import 'package:madkrapow_merchant/features/menu/presentation/screens/menu_management_screen.dart';
import 'package:madkrapow_merchant/features/menu/presentation/screens/modifier_management_screen.dart';
import 'package:madkrapow_merchant/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';
import 'package:madkrapow_merchant/features/printing/providers/printer_providers.dart';
import 'package:madkrapow_merchant/features/promos/presentation/screens/promo_list_screen.dart';
import 'package:madkrapow_merchant/features/promos/providers/promo_providers.dart';
import 'package:madkrapow_merchant/features/settings/data/settings_repository.dart';
import 'package:madkrapow_merchant/features/settings/presentation/screens/settings_screen.dart';
import 'package:madkrapow_merchant/features/settings/providers/settings_providers.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show RealtimeChannel;

import '../../../support/appearance_matrix.dart';

class _FixtureSignIn extends AdminSignInNotifier {
  int attempts = 0;

  @override
  Future<void> signIn({required String email, required String password}) async {
    attempts++;
    state = AsyncError(StateError('Fixture access denied'), StackTrace.empty);
  }
}

class _FixtureChannel extends Fake implements RealtimeChannel {}

class _FixtureMenu extends Fake implements MenuRepository {
  int subscribed = 0;
  int unsubscribed = 0;

  @override
  RealtimeChannel subscribeToMenuChanges({required void Function() onChange}) {
    subscribed++;
    return _FixtureChannel();
  }

  @override
  void unsubscribeFromChannel(RealtimeChannel channel) {
    unsubscribed++;
  }
}

class _FixtureSalesReport extends SalesReportNotifier {
  _FixtureSalesReport({this.fail = false});

  final bool fail;

  @override
  Future<SalesReportData> build() async {
    if (fail) throw StateError('Fixture reporting unavailable');
    return const SalesReportData(
      orders: [],
      orderItems: [],
      categories: [],
      menuItems: [],
    );
  }
}

class _UnusedUpdater extends Fake implements GithubUpdater {
  @override
  void dispose() {}
}

Future<void> _mount(
  WidgetTester tester,
  Widget screen, {
  List<Override> overrides = const [],
}) async {
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: overrides,
      child: MaterialApp(theme: merchantFixtureTheme, home: screen),
    ),
  );
  await tester.pump();
}

void main() {
  testUITheme('sign-in validation and denied-access feedback are readable', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(600, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final fake = _FixtureSignIn();
    await _mount(
      tester,
      const AdminSignInScreen(),
      overrides: [adminSignInProvider.overrideWith(() => fake)],
    );
    await tester.tap(find.text('Sign In'));
    await tester.pump();
    expect(find.text('Email is required'), findsOneWidget);
    expect(fake.attempts, 0);

    await tester.enterText(
      find.byType(TextFormField).first,
      'operator@example.invalid',
    );
    await tester.enterText(find.byType(TextFormField).last, 'fixture-password');
    await tester.tap(find.text('Sign In'));
    await tester.pumpAndSettle();
    final error = find.textContaining('Fixture access denied');
    expect(error, findsOneWidget);
    expect(fake.attempts, 1);
    final theme = merchantFixtureTheme;
    expect(
      tester.widget<SnackBar>(find.byType(SnackBar)).backgroundColor,
      theme.colorScheme.error,
    );
    expect(
      DefaultTextStyle.of(tester.element(error)).style.color,
      theme.brightness == Brightness.light
          ? theme.colorScheme.onError
          : theme.snackBarTheme.contentTextStyle!.color,
    );
  });

  testUITheme('menu handles loading, failures and empty categories', (
    tester,
  ) async {
    final pending = Completer<List<CategoryWithItems>>();
    for (final fixture
        in <
          ({Future<List<CategoryWithItems>> Function() load, String? message})
        >[
          (load: () => pending.future, message: null),
          (
            load: () async => throw StateError('Fixture menu unavailable'),
            message: 'Fixture menu unavailable',
          ),
          (load: () async => const [], message: 'No menu categories yet'),
        ]) {
      final menu = _FixtureMenu();
      await _mount(
        tester,
        const MenuManagementScreen(),
        overrides: [
          menuRepositoryProvider.overrideWithValue(menu),
          categoriesWithItemsProvider.overrideWith((ref) => fixture.load()),
        ],
      );
      final message = fixture.message;
      if (message == null) {
        expect(find.byType(CircularProgressIndicator), findsOneWidget);
      } else {
        await tester.pumpAndSettle();
        expect(find.textContaining(message), findsOneWidget);
      }
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(menu.subscribed, 1);
      expect(menu.unsubscribed, 1);
    }
    pending.complete(const []);
    await _mount(
      tester,
      const ModifierManagementScreen(),
      overrides: [modifierGroupsProvider.overrideWith((ref) async => [])],
    );
    await tester.pumpAndSettle();
    expect(find.text('No modifier groups yet'), findsOneWidget);
  });

  testUITheme('staff, promotion and reporting empty states render', (
    tester,
  ) async {
    await _mount(
      tester,
      const EmployeeListScreen(),
      overrides: [
        employeesProvider.overrideWith((ref) async => []),
        canManageStaffProvider.overrideWithValue(false),
      ],
    );
    await tester.pumpAndSettle();
    expect(find.text('No employees found.'), findsOneWidget);
    await _mount(
      tester,
      const PromoListScreen(),
      overrides: [
        promosProvider.overrideWith((ref) async => []),
        canManageStaffProvider.overrideWithValue(false),
        promoRealtimeWatcherProvider.overrideWith((ref) {}),
      ],
    );
    await tester.pumpAndSettle();
    expect(find.text('No promotions yet'), findsOneWidget);
    for (final fail in [false, true]) {
      await _mount(
        tester,
        const SalesReportsScreen(),
        overrides: [
          salesReportProvider.overrideWith(
            () => _FixtureSalesReport(fail: fail),
          ),
          salesReportAutoRefreshProvider.overrideWith((ref) => null),
        ],
      );
      await tester.pumpAndSettle();
      expect(
        find.text(fail ? 'Could not load sales report' : 'No orders found'),
        findsOneWidget,
      );
    }
  });

  testUITheme('printer and updater settings render without device access', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      PrinterSettingsStore.enabledKey: false,
      PrinterSettingsStore.hostKey: '',
    });
    final prefs = await SharedPreferences.getInstance();
    tester.view.physicalSize = const Size(720, 1900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await _mount(
      tester,
      const SettingsScreen(),
      overrides: [
        updateSettingsProvider.overrideWithValue(UpdateSettingsService(prefs)),
        githubUpdaterProvider.overrideWithValue(_UnusedUpdater()),
        packageInfoProvider.overrideWithValue(
          PackageInfo(
            appName: 'Merchant fixture',
            packageName: 'fixture.invalid',
            version: '1.0.0',
            buildNumber: '1',
          ),
        ),
        noticeSettingsProvider.overrideWith(
          (ref) async => NoticeSettings.disabled,
        ),
        operatingHoursProvider.overrideWith(
          (ref) async =>
              const StoreHoursSnapshot(hours: {}, source: 'store_settings'),
        ),
        printerSettingsStoreProvider.overrideWithValue(
          PrinterSettingsStore(prefs),
        ),
      ],
    );
    // The notice preview can animate indefinitely; settle a bounded frame
    // instead of waiting for every animation to stop.
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Check for updates now'), findsOneWidget);
    final testPrint = find.ancestor(
      of: find.text('Test print'),
      matching: find.byWidgetPredicate((widget) => widget is OutlinedButton),
    );
    expect(tester.widget<OutlinedButton>(testPrint.first).onPressed, isNull);
  });
}
