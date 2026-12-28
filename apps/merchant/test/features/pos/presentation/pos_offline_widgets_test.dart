import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_access.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_lease.dart';
import 'package:madkrapow_merchant/features/pos/presentation/widgets/pos_offline_lock_panel.dart';
import 'package:madkrapow_merchant/features/pos/presentation/widgets/pos_offline_pin_dialog.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../support/appearance_matrix.dart';

DateTime _fixedClock() => DateTime.utc(2026, 12, 13, 10);

Future<List<int>> _hashPinForWidgetTest({
  required String pin,
  required List<int> salt,
  required int iterations,
}) async => derivePosPinHash(pin: pin, salt: salt, iterations: iterations);

PosOfflineLeaseController _controller({
  String scope = 'widget-lease',
  String staffId = 'staff-1',
  required Future<PosOfflineVerifyResult> Function() verify,
  required Future<bool> Function() isOnline,
  PosOfflinePinHasher? hashPin,
}) {
  final controller = PosOfflineLeaseController(
    scope: scope,
    staffId: staffId,
    role: StaffRole.cashier,
    verify: verify,
    isOnline: isOnline,
    prefsLoader: SharedPreferences.getInstance,
    clock: _fixedClock,
    hashPin: hashPin ?? _hashPinForWidgetTest,
  );
  return controller;
}

void main() {
  testUITheme('offline lock panel unlocks with the local PIN', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final online = _controller(
      verify: () async => PosOfflineVerifyResult.verified,
      isOnline: () async => true,
    );
    await online.initialize();
    expect(online.canOperate, isTrue);
    expect(await online.setPin('1234'), PosOfflinePinSetupResult.saved);

    // A fresh offline process always asks the PIN even with a valid lease.
    final offline = _controller(
      verify: () async => PosOfflineVerifyResult.unreachable,
      isOnline: () async => false,
    );
    await offline.initialize();
    expect(offline.pinConfigured, isTrue);
    expect(offline.locked, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(body: PosOfflineLockPanel(controller: offline)),
      ),
    );
    expect(find.text('POS is locked'), findsOneWidget);

    await tester.enterText(
      find.byKey(const ValueKey('pos-offline-pin-field')),
      '9999',
    );
    await tester.tap(find.byKey(const ValueKey('pos-offline-unlock-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(find.text('Incorrect PIN. 4 attempts remaining.'), findsOneWidget);
    expect(offline.canOperate, isFalse);

    await tester.enterText(
      find.byKey(const ValueKey('pos-offline-pin-field')),
      '1234',
    );
    await tester.tap(find.byKey(const ValueKey('pos-offline-unlock-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(offline.canOperate, isTrue);
    await tester.pumpWidget(const SizedBox());
    online.dispose();
    offline.dispose();
  });

  testUITheme('offline lock panel without a PIN asks for online verification', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final controller = _controller(
      verify: () async => PosOfflineVerifyResult.unreachable,
      isOnline: () async => true,
    );
    await controller.initialize();
    expect(controller.locked, isTrue);
    expect(controller.pinConfigured, isFalse);

    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(body: PosOfflineLockPanel(controller: controller)),
      ),
    );
    expect(find.text('Offline POS locked'), findsOneWidget);
    expect(find.byKey(const ValueKey('pos-offline-pin-field')), findsNothing);

    await tester.tap(find.byKey(const ValueKey('pos-offline-verify-button')));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Could not reach the server. Check the connection and try again.',
      ),
      findsOneWidget,
    );
    expect(controller.canOperate, isFalse);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('offline lock panel reports when still offline', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = _controller(
      verify: () async => PosOfflineVerifyResult.unreachable,
      isOnline: () async => false,
    );
    await controller.initialize();
    expect(controller.locked, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(body: PosOfflineLockPanel(controller: controller)),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('pos-offline-verify-button')));
    await tester.pumpAndSettle();
    expect(
      find.text('Still offline. Connect to the internet and try again.'),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('PIN dialog sets and changes the offline PIN', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = _controller(
      scope: 'widget-dialog',
      verify: () async => PosOfflineVerifyResult.verified,
      isOnline: () async => true,
    );
    await controller.initialize();
    expect(controller.canOperate, isTrue);
    expect(controller.pinConfigured, isFalse);

    bool? result;
    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                result = await showDialog<bool>(
                  context: context,
                  builder: (_) => PosOfflinePinDialog(controller: controller),
                );
              },
              child: const Text('Open PIN dialog'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open PIN dialog'));
    await tester.pumpAndSettle();
    expect(find.text('Set offline PIN'), findsOneWidget);

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '1234',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '9999',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(find.text('The new PINs do not match.'), findsOneWidget);
    expect(result, isNull);

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '1234',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(find.text('Set offline PIN'), findsNothing);
    expect(controller.pinConfigured, isTrue);

    result = null;
    await tester.tap(find.text('Open PIN dialog'));
    await tester.pumpAndSettle();
    expect(find.text('Change offline PIN'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('pos-pin-reset-online-button')),
      findsOneWidget,
    );

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-current-field')),
      '0000',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '5678',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '5678',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(
      find.text('Current PIN is incorrect. 4 attempts remaining.'),
      findsOneWidget,
    );
    expect(result, isNull);

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-current-field')),
      '1234',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(find.text('Change offline PIN'), findsNothing);
    expect(
      await controller.unlockWithPin('5678'),
      PosOfflinePinUnlockResult.unlocked,
    );
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('PIN dialog refuses a new PIN while the POS is locked', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final controller = _controller(
      scope: 'widget-dialog-locked',
      verify: () async => PosOfflineVerifyResult.unreachable,
      isOnline: () async => false,
    );
    await controller.initialize();
    expect(controller.pinConfigured, isFalse);

    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(body: PosOfflinePinDialog(controller: controller)),
      ),
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '1234',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '1234',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('This cashier is not verified right now.'),
      findsOneWidget,
    );
    expect(controller.pinConfigured, isFalse);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('lock panel requires sign-in after a server rejection', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    var verifyResult = PosOfflineVerifyResult.verified;
    final controller = _controller(
      scope: 'widget-signin',
      verify: () async => verifyResult,
      isOnline: () async => true,
    );
    await controller.initialize();
    expect(
      await controller.setPin('1234'),
      PosOfflinePinSetupResult.saved,
    );
    verifyResult = PosOfflineVerifyResult.rejected;
    expect(await controller.verifyNow(), PosOfflineVerifyResult.rejected);
    expect(controller.signInRequired, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(body: PosOfflineLockPanel(controller: controller)),
      ),
    );
    expect(find.text('Sign in again'), findsOneWidget);
    expect(find.byKey(const ValueKey('pos-offline-pin-field')), findsNothing);
    expect(
      find.byKey(const ValueKey('pos-offline-unlock-button')),
      findsNothing,
    );
    await tester.tap(find.byKey(const ValueKey('pos-offline-verify-button')));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'This session is no longer valid. Sign in again as this cashier.',
      ),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('PIN dialog reset online verifies before saving a new PIN', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    var verifyResult = PosOfflineVerifyResult.verified;
    var online = true;
    final controller = _controller(
      scope: 'widget-dialog-reset',
      verify: () async => verifyResult,
      isOnline: () async => online,
    );
    await controller.initialize();
    expect(
      await controller.setPin('1234'),
      PosOfflinePinSetupResult.saved,
    );

    bool? result;
    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                result = await showDialog<bool>(
                  context: context,
                  builder: (_) => PosOfflinePinDialog(controller: controller),
                );
              },
              child: const Text('Open PIN dialog'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open PIN dialog'));
    await tester.pumpAndSettle();
    expect(find.text('Change offline PIN'), findsOneWidget);

    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '5678',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '5678',
    );
    verifyResult = PosOfflineVerifyResult.unreachable;
    online = false;
    await tester.tap(find.byKey(const ValueKey('pos-pin-reset-online-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Reconnect to the internet and verify this cashier again before '
        'resetting the PIN.',
      ),
      findsOneWidget,
    );
    expect(result, isNull);
    expect(find.text('Change offline PIN'), findsOneWidget);

    verifyResult = PosOfflineVerifyResult.verified;
    online = true;
    await tester.tap(find.byKey(const ValueKey('pos-pin-reset-online-button')));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(find.text('Change offline PIN'), findsNothing);
    expect(
      await controller.unlockWithPin('5678'),
      PosOfflinePinUnlockResult.unlocked,
    );
    expect(
      await controller.unlockWithPin('1234'),
      PosOfflinePinUnlockResult.wrongPin,
    );
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });

  testUITheme('PIN dialog cannot be dismissed by the barrier while saving', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final gate = Completer<void>();
    final controller = _controller(
      scope: 'widget-dialog-busy',
      verify: () async => PosOfflineVerifyResult.verified,
      isOnline: () async => true,
      hashPin: ({
        required String pin,
        required List<int> salt,
        required int iterations,
      }) async {
        await gate.future;
        return _hashPinForWidgetTest(pin: pin, salt: salt, iterations: iterations);
      },
    );
    await controller.initialize();
    expect(controller.canOperate, isTrue);

    bool? result;
    await tester.pumpWidget(
      MaterialApp(
        theme: merchantFixtureTheme,
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                result = await showDialog<bool>(
                  context: context,
                  builder: (_) => PosOfflinePinDialog(controller: controller),
                );
              },
              child: const Text('Open PIN dialog'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open PIN dialog'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-new-field')),
      '1234',
    );
    await tester.enterText(
      find.byKey(const ValueKey('pos-pin-confirm-field')),
      '1234',
    );
    await tester.tap(find.byKey(const ValueKey('pos-pin-save-button')));
    await tester.pump(const Duration(milliseconds: 20));

    await tester.tapAt(const Offset(10, 10));
    await tester.pump();
    expect(find.text('Set offline PIN'), findsOneWidget);
    expect(result, isNull);

    gate.complete();
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(controller.pinConfigured, isTrue);
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
  });
}
