import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/promos/presentation/screens/placeholder_more_screen.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:madkrapow_merchant/features/settings/providers/appearance_provider.dart';

import '../../../../support/appearance_matrix.dart';

Future<void> pumpMore(WidgetTester tester, {required StaffRole? role}) async {
  tester.view.physicalSize = const Size(800, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  SharedPreferences.setMockInitialValues({});
  final preferences = await SharedPreferences.getInstance();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        appearancePreferencesProvider.overrideWithValue(preferences),
        // Derived from the role so the real permission boundary is expressed:
        // a manager has canManageStaff == true but isAdmin == false.
        staffRoleProvider.overrideWithValue(role),
        isAdminProvider.overrideWithValue(role == StaffRole.admin),
        canManageStaffProvider.overrideWithValue(role?.canManageStaff ?? false),
      ],
      child: MaterialApp(
        theme: merchantFixtureTheme,
        home: const Scaffold(body: PlaceholderMoreScreen()),
      ),
    ),
  );
  await tester.pump();
}

void main() {
  setUp(() {
    PackageInfo.setMockInitialValues(
      appName: 'Mad Krapow Merchant',
      packageName: 'com.madkrapow.merchant',
      version: '1.0.0',
      buildNumber: '1',
      buildSignature: '',
    );
  });

  testUITheme('admin sees the accurate settings description', (tester) async {
    await pumpMore(tester, role: StaffRole.admin);
    expect(
      find.text('Store hours, notice bar and printer settings'),
      findsOneWidget,
    );
    expect(find.text('HubboPOS integration and store config'), findsNothing);
    expect(find.text('Appearance settings'), findsOneWidget);
    expect(find.byType(AppAppearanceToggle), findsOneWidget);
    expect(find.text('System'), findsNothing);
  });

  testUITheme('manager sees staff management but not the settings tile', (
    tester,
  ) async {
    await pumpMore(tester, role: StaffRole.manager);
    expect(find.text('Staff Management'), findsOneWidget);
    expect(find.text('Settings'), findsNothing);
    expect(find.text('Appearance settings'), findsOneWidget);
    expect(find.byType(AppAppearanceToggle), findsOneWidget);
    expect(find.text('System'), findsNothing);
    // An always-present tile must still render, so a blank screen fails too.
    expect(find.text('Sign Out'), findsOneWidget);
  });

  testUITheme('non-admin does not see the settings tile', (tester) async {
    await pumpMore(tester, role: null);
    expect(find.text('Settings'), findsNothing);
    expect(find.text('Appearance settings'), findsOneWidget);
    expect(find.byType(AppAppearanceToggle), findsOneWidget);
    expect(find.text('System'), findsNothing);
    // Guard against a blank-screen regression passing the negative assertion.
    expect(find.text('Sign Out'), findsOneWidget);
    expect(find.text('Notification Settings'), findsOneWidget);
  });
}
