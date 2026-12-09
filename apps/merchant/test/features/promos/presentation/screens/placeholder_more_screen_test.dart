import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/auth/providers/admin_auth_providers.dart';
import 'package:madkrapow_merchant/features/promos/presentation/screens/placeholder_more_screen.dart';
import 'package:package_info_plus/package_info_plus.dart';

Future<void> pumpMore(WidgetTester tester, {required bool admin}) async {
  tester.view.physicalSize = const Size(800, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        isAdminProvider.overrideWithValue(admin),
        canManageStaffProvider.overrideWithValue(admin),
        staffRoleProvider.overrideWithValue(admin ? StaffRole.admin : null),
      ],
      child: const MaterialApp(home: Scaffold(body: PlaceholderMoreScreen())),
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

  testWidgets('admin sees the accurate settings description', (tester) async {
    await pumpMore(tester, admin: true);
    expect(
      find.text('Store hours, notice bar and printer settings'),
      findsOneWidget,
    );
    expect(find.text('HubboPOS integration and store config'), findsNothing);
  });

  testWidgets('non-admin does not see the settings tile', (tester) async {
    await pumpMore(tester, admin: false);
    expect(find.text('Settings'), findsNothing);
  });
}
