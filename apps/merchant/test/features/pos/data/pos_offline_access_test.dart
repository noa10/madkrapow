import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:gotrue/gotrue.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_access.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_lease.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _scope = 'fixture-scope';
const _staff = 'cashier-1';

Future<List<int>> _hashPinInTest({
  required String pin,
  required List<int> salt,
  required int iterations,
}) async => derivePosPinHash(pin: pin, salt: salt, iterations: iterations);

Map<String, Object> _pinCredential(
  String pin, {
  int iterations = PosOfflineLeaseController.pinIterations,
  int failures = 0,
  int? lockedUntilMs,
}) {
  final salt = List<int>.generate(16, (index) => index + 1);
  final hash = derivePosPinHash(pin: pin, salt: salt, iterations: iterations);
  return {
    'v': 1,
    'salt': base64Encode(salt),
    'hash': base64Encode(hash),
    'iterations': iterations,
    'failures': failures,
    'locked_until_ms': ?lockedUntilMs,
  };
}

String _leaseJson({
  String staffId = _staff,
  StaffRole role = StaffRole.cashier,
  required DateTime expiresAt,
}) => jsonEncode(
  PosOfflineLease(staffId: staffId, role: role, expiresAt: expiresAt).toJson(),
);

Session _session({String id = _staff, StaffRole role = StaffRole.cashier}) {
  final user = User(
    id: id,
    appMetadata: {'role': role.name},
    userMetadata: const {},
    aud: 'authenticated',
    createdAt: '2026-12-13T00:00:00Z',
  );
  return Session(accessToken: 'token', tokenType: 'bearer', user: user);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late DateTime now;
  late bool online;
  late PosOfflineVerifyResult verifyResult;
  late int verifyCalls;
  late StreamController<AuthState> events;
  late List<PosOfflineLeaseController> controllers;

  setUp(() {
    now = DateTime.utc(2026, 12, 13, 10);
    online = false;
    verifyResult = PosOfflineVerifyResult.verified;
    verifyCalls = 0;
    events = StreamController<AuthState>.broadcast();
    controllers = [];
  });

  tearDown(() async {
    for (final controller in controllers) {
      controller.dispose();
    }
    await events.close();
  });

  PosOfflineLeaseController build({StaffRole role = StaffRole.cashier}) {
    final controller = PosOfflineLeaseController(
      scope: _scope,
      staffId: _staff,
      role: role,
      verify: () async {
        verifyCalls++;
        return verifyResult;
      },
      isOnline: () async => online,
      prefsLoader: SharedPreferences.getInstance,
      authEvents: events.stream,
      clock: () => now,
      hashPin: _hashPinInTest,
      heartbeatInterval: const Duration(hours: 1),
    );
    controllers.add(controller);
    return controller;
  }

  Future<void> settle() => pumpEventQueue(times: 50);

  test('PBKDF2-HMAC-SHA256 matches the reference vector', () {
    final hash = derivePosPinHash(
      pin: 'password',
      salt: utf8.encode('salt'),
      iterations: 1,
    );
    expect(
      hash.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join(),
      '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
    );
    expect(constantTimeEquals([1, 2, 3], [1, 2, 3]), isTrue);
    expect(constantTimeEquals([1, 2, 3], [1, 2, 4]), isFalse);
    expect(constantTimeEquals([1, 2], [1, 2, 3]), isFalse);
    expect(
      () => derivePosPinHash(pin: '1234', salt: [1], iterations: 0),
      throwsArgumentError,
    );
    expect(
      () => derivePosPinHash(pin: '1234', salt: [1], iterations: -1),
      throwsArgumentError,
    );
  });

  test('async PBKDF2 derivation matches the reference vector', () async {
    final hash = await derivePosPinHashAsync(
      pin: 'password',
      salt: utf8.encode('salt'),
      iterations: 1,
    );
    expect(
      hash.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join(),
      '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
    );
    await expectLater(
      derivePosPinHashAsync(pin: '1234', salt: [1], iterations: 0),
      throwsArgumentError,
    );
  });

  test('PIN and lease parsing reject malformed or unsafe records', () {
    expect(isValidPosPin('1234'), isTrue);
    expect(isValidPosPin('123456'), isTrue);
    expect(isValidPosPin('123'), isFalse);
    expect(isValidPosPin('1234567'), isFalse);
    expect(isValidPosPin('12a4'), isFalse);

    final valid = _pinCredential('1234');
    expect(
      PosOfflinePinCredential.fromJsonString(jsonEncode(valid)),
      isNotNull,
    );
    expect(
      PosOfflinePinCredential.fromJsonString(
        jsonEncode({...valid, 'iterations': 10}),
      ),
      isNull,
    );
    expect(
      PosOfflinePinCredential.fromJsonString(
        jsonEncode({...valid, 'iterations': 1000}),
      ),
      isNull,
    );
    expect(
      PosOfflinePinCredential.fromJsonString(
        jsonEncode({...valid, 'iterations': 120000}),
      ),
      isNull,
    );
    final withFailures = _pinCredential('1234', failures: 3);
    expect(
      PosOfflinePinCredential.fromJsonString(
        jsonEncode(withFailures),
      )?.failures,
      3,
    );
    expect(
      PosOfflinePinCredential.fromJsonString(
        jsonEncode({
          ...valid,
          'hash': base64Encode([1, 2, 3]),
        }),
      ),
      isNull,
    );

    final lease = PosOfflineLease(
      staffId: _staff,
      role: StaffRole.cashier,
      expiresAt: now.add(const Duration(hours: 1)),
    );
    expect(
      PosOfflineLease.fromJsonString(jsonEncode(lease.toJson())),
      isNotNull,
    );
    expect(
      PosOfflineLease.fromJsonString(
        jsonEncode({...lease.toJson(), 'role': 'unknown'}),
      ),
      isNull,
    );
    expect(
      lease.isValidFor(staffId: _staff, role: StaffRole.cashier, now: now),
      isTrue,
    );
    expect(
      lease.isValidFor(staffId: _staff, role: StaffRole.manager, now: now),
      isFalse,
    );
    expect(
      lease.isValidFor(
        staffId: _staff,
        role: StaffRole.cashier,
        now: now.add(const Duration(hours: 1)),
      ),
      isFalse,
    );
  });

  test('initialSession never grants access from a restored session', () async {
    SharedPreferences.setMockInitialValues({});
    final controller = build();
    await controller.initialize();
    expect(controller.locked, isTrue);

    events.add(AuthState(AuthChangeEvent.initialSession, _session()));
    await settle();

    expect(controller.canOperate, isFalse);
    expect(controller.lease, isNull);
    expect(verifyCalls, 0);
    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
      isNull,
    );
  });

  test('tokenRefreshed offline does not renew; online it verifies', () async {
    SharedPreferences.setMockInitialValues({});
    final controller = build();
    await controller.initialize();

    events.add(AuthState(AuthChangeEvent.tokenRefreshed, _session()));
    await settle();
    expect(controller.canOperate, isFalse);
    expect(verifyCalls, 0);

    online = true;
    events.add(AuthState(AuthChangeEvent.tokenRefreshed, _session()));
    await settle();
    expect(verifyCalls, 1);
    expect(controller.canOperate, isTrue);
    expect(controller.lease?.expiresAt, now.add(const Duration(hours: 12)));
  });

  test(
    'signedIn grants a 12h lease only for the matching staff and role',
    () async {
      SharedPreferences.setMockInitialValues({});
      final controller = build();
      await controller.initialize();

      events.add(
        AuthState(AuthChangeEvent.signedIn, _session(id: 'someone-else')),
      );
      await settle();
      expect(controller.canOperate, isFalse);

      events.add(
        AuthState(AuthChangeEvent.signedIn, _session(role: StaffRole.kitchen)),
      );
      await settle();
      expect(controller.canOperate, isFalse);

      events.add(AuthState(AuthChangeEvent.signedIn, _session()));
      await settle();
      expect(controller.canOperate, isTrue);
      expect(controller.signInRequired, isFalse);
      expect(controller.lease?.expiresAt, now.add(const Duration(hours: 12)));
      final prefs = await SharedPreferences.getInstance();
      expect(
        PosOfflineLease.fromJsonString(
          prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
        )?.expiresAt,
        now.add(const Duration(hours: 12)),
      );
    },
  );

  test(
    'offline cold start: valid lease without PIN keeps legacy access without renewal',
    () async {
      final expires = now.add(const Duration(hours: 3));
      SharedPreferences.setMockInitialValues({
        PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
          expiresAt: expires,
        ),
      });
      final controller = build();
      await controller.initialize();

      expect(controller.canOperate, isTrue);
      expect(controller.pinConfigured, isFalse);
      expect(controller.lease?.expiresAt, expires);
      final prefs = await SharedPreferences.getInstance();
      expect(
        PosOfflineLease.fromJsonString(
          prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
        )?.expiresAt,
        expires,
      );
    },
  );

  test('offline cold start: expired or mismatched lease is locked', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
        expiresAt: now.subtract(const Duration(seconds: 1)),
      ),
    });
    final expired = build();
    await expired.initialize();
    expect(expired.canOperate, isFalse);
    expect(expired.locked, isTrue);
    expect(verifyCalls, 0);

    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
        staffId: 'someone-else',
        expiresAt: now.add(const Duration(hours: 4)),
      ),
    });
    final mismatched = build();
    await mismatched.initialize();
    expect(mismatched.canOperate, isFalse);
    expect(verifyCalls, 0);
  });

  test(
    'offline cold start with a PIN always asks for the PIN, even with a fresh lease',
    () async {
      final expires = now.add(const Duration(hours: 6));
      SharedPreferences.setMockInitialValues({
        PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
          expiresAt: expires,
        ),
        PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
          _pinCredential('2468'),
        ),
      });
      final controller = build();
      await controller.initialize();

      expect(controller.pinConfigured, isTrue);
      expect(controller.canOperate, isFalse);
      expect(controller.locked, isTrue);

      final prefs = await SharedPreferences.getInstance();
      expect(
        PosOfflineLease.fromJsonString(
          prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
        )?.expiresAt,
        expires,
      );

      expect(
        await controller.unlockWithPin('0000'),
        PosOfflinePinUnlockResult.wrongPin,
      );
      expect(controller.pinAttemptsRemaining, 4);
      expect(
        await controller.unlockWithPin('2468'),
        PosOfflinePinUnlockResult.unlocked,
      );
      expect(controller.canOperate, isTrue);
      expect(controller.lease?.expiresAt, now.add(const Duration(hours: 12)));
      expect(controller.locked, isFalse);
    },
  );

  test('persisted partial PIN failures still count after a restart', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
        expiresAt: now.add(const Duration(hours: 6)),
      ),
      PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
        _pinCredential('2468', failures: 3),
      ),
    });
    final controller = build();
    await controller.initialize();

    expect(controller.pinAttemptsRemaining, 2);
    expect(
      await controller.unlockWithPin('0000'),
      PosOfflinePinUnlockResult.wrongPin,
    );
    expect(controller.pinAttemptsRemaining, 1);
    expect(
      await controller.unlockWithPin('0000'),
      PosOfflinePinUnlockResult.lockedOut,
    );
    expect(controller.canOperate, isFalse);
  });

  test('PIN lockout after five failures clears after the cooldown', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
        _pinCredential('2468'),
      ),
    });
    final controller = build();
    await controller.initialize();

    for (var i = 0; i < PosOfflineLeaseController.maxPinAttempts - 1; i++) {
      expect(
        await controller.unlockWithPin('0000'),
        PosOfflinePinUnlockResult.wrongPin,
      );
    }
    expect(controller.pinAttemptsRemaining, 1);
    expect(
      await controller.unlockWithPin('0000'),
      PosOfflinePinUnlockResult.lockedOut,
    );
    expect(controller.pinAttemptsRemaining, 0);
    expect(controller.pinLockRemaining, PosOfflineLeaseController.pinLockout);
    expect(
      await controller.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.lockedOut,
    );
    expect(controller.canOperate, isFalse);

    // Lockout survives a process restart.
    final restarted = build();
    await restarted.initialize();
    expect(
      await restarted.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.lockedOut,
    );

    now = now.add(const Duration(minutes: 1, seconds: 1));
    expect(
      await restarted.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.unlocked,
    );
    expect(restarted.pinAttemptsRemaining, 5);
    expect(restarted.canOperate, isTrue);
  });

  test(
    'online verification failure keeps the cached lease; success extends it',
    () async {
      final expires = now.add(const Duration(hours: 1));
      SharedPreferences.setMockInitialValues({
        PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
          expiresAt: expires,
        ),
      });
      online = true;
      verifyResult = PosOfflineVerifyResult.unreachable;
      final controller = build();
      await controller.initialize();
      await settle();

      expect(verifyCalls, 1);
      expect(controller.canOperate, isTrue);
      expect(controller.lease?.expiresAt, expires);

      verifyResult = PosOfflineVerifyResult.verified;
      // Within the retry throttle, a plain check does nothing.
      expect(await controller.verifyIfNeeded(), isNull);
      expect(verifyCalls, 1);

      // A forced check (connectivity regained) succeeds and renews the lease.
      expect(
        await controller.verifyIfNeeded(force: true),
        PosOfflineVerifyResult.verified,
      );
      expect(controller.lease?.expiresAt, now.add(const Duration(hours: 12)));
    },
  );

  test(
    'server rejection clears the lease and blocks PIN unlock until sign-in',
    () async {
      SharedPreferences.setMockInitialValues({
        PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
          expiresAt: now.add(const Duration(hours: 6)),
        ),
        PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
          _pinCredential('2468'),
        ),
      });
      online = true;
      verifyResult = PosOfflineVerifyResult.rejected;
      final controller = build();
      await controller.initialize();
      await settle();

      expect(controller.canOperate, isFalse);
      expect(controller.signInRequired, isTrue);
      final prefs = await SharedPreferences.getInstance();
      expect(
        prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
        isNull,
      );
      expect(
        await controller.unlockWithPin('2468'),
        PosOfflinePinUnlockResult.signInRequired,
      );
      expect(
        await controller.setPin('1357'),
        PosOfflinePinSetupResult.alreadyConfigured,
      );

      // A fresh sign-in clears the refusal.
      events.add(AuthState(AuthChangeEvent.signedIn, _session()));
      await settle();
      expect(controller.signInRequired, isFalse);
      expect(controller.canOperate, isTrue);
    },
  );

  test('signedOut clears access and blocks PIN unlock offline', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
        expiresAt: now.add(const Duration(hours: 6)),
      ),
      PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
        _pinCredential('2468'),
      ),
    });
    online = true;
    final controller = build();
    await controller.initialize();
    await settle();
    expect(controller.canOperate, isTrue);

    events.add(const AuthState(AuthChangeEvent.signedOut, null));
    await settle();
    await settle();
    expect(controller.canOperate, isFalse);
    expect(controller.signInRequired, isTrue);
    expect(
      await controller.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.signInRequired,
    );
    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getString(PosOfflineLeaseController.leaseStorageKey(_scope)),
      isNull,
    );
    expect(
      prefs.getBool(PosOfflineLeaseController.signInRequiredStorageKey(_scope)),
      isTrue,
    );

    online = false;
    final restarted = build();
    await restarted.initialize();
    expect(restarted.canOperate, isFalse);
    expect(restarted.signInRequired, isTrue);
    expect(
      await restarted.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.signInRequired,
    );
  });

  test(
    'setPin requires verified access; changePin and resetPinOnline obey checks',
    () async {
      SharedPreferences.setMockInitialValues({});
      final controller = build();
      await controller.initialize();
      expect(controller.canOperate, isFalse);
      expect(
        await controller.setPin('1234'),
        PosOfflinePinSetupResult.notVerified,
      );

      online = true;
      expect(
        await controller.verifyIfNeeded(force: true),
        PosOfflineVerifyResult.verified,
      );
      expect(controller.canOperate, isTrue);
      expect(
        await controller.setPin('12'),
        PosOfflinePinSetupResult.invalidPin,
      );
      expect(await controller.setPin('1234'), PosOfflinePinSetupResult.saved);
      expect(
        await controller.setPin('5678'),
        PosOfflinePinSetupResult.alreadyConfigured,
      );

      final prefs = await SharedPreferences.getInstance();
      final stored = prefs.getString(
        PosOfflineLeaseController.pinStorageKey(_scope),
      );
      expect(stored, isNotNull);
      expect(stored, isNot(contains('1234')));
      final parsed = PosOfflinePinCredential.fromJsonString(stored)!;
      expect(parsed.iterations, PosOfflineLeaseController.pinIterations);

      final seeded = _pinCredential('1234');
      await prefs.setString(
        PosOfflineLeaseController.pinStorageKey(_scope),
        jsonEncode(seeded),
      );
      final fresh = build();
      await fresh.initialize();
      await settle();
      expect(fresh.canOperate, isTrue);

      expect(
        await fresh.changePin(currentPin: '0000', newPin: '5678'),
        PosOfflinePinChangeResult.wrongCurrentPin,
      );
      expect(
        await fresh.changePin(currentPin: '1234', newPin: '5678'),
        PosOfflinePinChangeResult.changed,
      );

      online = false;
      verifyResult = PosOfflineVerifyResult.unreachable;
      expect(
        await fresh.resetPinOnline('9999'),
        PosOfflinePinChangeResult.notVerified,
      );

      // Verify the new PIN works after an offline cold start.
      final restarted = build();
      await restarted.initialize();
      expect(restarted.canOperate, isFalse);
      expect(
        await restarted.unlockWithPin('1234'),
        PosOfflinePinUnlockResult.wrongPin,
      );
      expect(
        await restarted.unlockWithPin('5678'),
        PosOfflinePinUnlockResult.unlocked,
      );

      // Resetting a forgotten PIN needs a real successful server verification.
      final resetting = build();
      await resetting.initialize();
      online = true;
      verifyResult = PosOfflineVerifyResult.rejected;
      expect(
        await resetting.resetPinOnline('4321'),
        PosOfflinePinChangeResult.notVerified,
      );
      verifyResult = PosOfflineVerifyResult.verified;
      expect(
        await resetting.resetPinOnline('4321'),
        PosOfflinePinChangeResult.changed,
      );
    },
  );

  test(
    'checking stays true until preferences load and initial online check runs',
    () async {
      SharedPreferences.setMockInitialValues({});
      online = true;
      final completer = Completer<PosOfflineVerifyResult>();
      final controller = PosOfflineLeaseController(
        scope: _scope,
        staffId: _staff,
        role: StaffRole.cashier,
        verify: () => completer.future,
        isOnline: () async => true,
        prefsLoader: SharedPreferences.getInstance,
        clock: () => now,
        hashPin: _hashPinInTest,
        heartbeatInterval: const Duration(hours: 1),
      );
      controllers.add(controller);
      unawaited(controller.initialize());
      await settle();
      expect(controller.checking, isTrue);
      expect(controller.verifying, isTrue);
      expect(controller.canOperate, isFalse);
      expect(controller.locked, isFalse);

      completer.complete(PosOfflineVerifyResult.verified);
      await settle();
      expect(controller.checking, isFalse);
      expect(controller.verifying, isFalse);
      expect(controller.canOperate, isTrue);
      expect(controller.locked, isFalse);
    },
  );

  test(
    'persisted sign-in refusal blocks PIN unlock after an offline cold start',
    () async {
      SharedPreferences.setMockInitialValues({
        PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
          expiresAt: now.add(const Duration(hours: 6)),
        ),
        PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
          _pinCredential('2468'),
        ),
        PosOfflineLeaseController.signInRequiredStorageKey(_scope): true,
      });
      online = false;
      final controller = build();
      await controller.initialize();

      expect(controller.canOperate, isFalse);
      expect(controller.signInRequired, isTrue);
      expect(
        await controller.unlockWithPin('2468'),
        PosOfflinePinUnlockResult.signInRequired,
      );

      online = true;
      verifyResult = PosOfflineVerifyResult.verified;
      events.add(AuthState(AuthChangeEvent.signedIn, _session()));
      await settle();
      await settle();
      expect(controller.signInRequired, isFalse);
      expect(controller.canOperate, isTrue);
      final prefs = await SharedPreferences.getInstance();
      expect(
        prefs.getBool(PosOfflineLeaseController.signInRequiredStorageKey(_scope)),
        isNull,
      );
    },
  );

  test('a lease extending beyond the 12 hour window is rejected', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.leaseStorageKey(_scope): _leaseJson(
        expiresAt: now.add(
          PosOfflineLeaseController.leaseDuration +
              const Duration(milliseconds: 1),
        ),
      ),
    });
    online = false;
    final controller = build();
    await controller.initialize();
    expect(controller.canOperate, isFalse);
    expect(controller.locked, isTrue);
  });

  test('an implausible future PIN lockout timestamp is ignored', () async {
    SharedPreferences.setMockInitialValues({
      PosOfflineLeaseController.pinStorageKey(_scope): jsonEncode(
        _pinCredential(
          '2468',
          lockedUntilMs: now
              .add(const Duration(minutes: 5))
              .millisecondsSinceEpoch,
        ),
      ),
    });
    online = false;
    final controller = build();
    await controller.initialize();
    expect(controller.pinLockRemaining, isNull);
    expect(
      await controller.unlockWithPin('2468'),
      PosOfflinePinUnlockResult.unlocked,
    );
  });
}
