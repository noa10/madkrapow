import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:gotrue/gotrue.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../core/constants/roles.dart';
import 'pos_offline_lease.dart';

/// Whether the cashier may start or confirm a new offline POS action.
typedef CanRecordOfflineSale = bool Function();

/// Whether offline access is still being restored/verified.
typedef OfflineLeaseChecking = bool Function();

/// Owns the offline POS lease and local PIN for one staff member on this
/// device.
///
/// Rules:
/// - A stored session restored from disk ([AuthChangeEvent.initialSession])
///   never grants or renews offline access.
/// - Only a real server verification (including a server-backed sign-in or
///   token refresh event) or a successful local PIN unlock grants access.
/// - Online verification mints/extends a 12-hour lease. Offline PIN unlock
///   also starts a fresh 12-hour lease; it is never automatic.
/// - An offline cold start with a configured PIN always requires the PIN,
///   even when the stored lease has not expired. Staff who never configured
///   a PIN keep the old behaviour: a valid stored lease opens the POS.
/// - A definitive server rejection blocks PIN unlock until verification
///   succeeds again.
class PosOfflineLeaseController extends ChangeNotifier {
  PosOfflineLeaseController({
    required this.scope,
    required this.staffId,
    required this.role,
    required this.verify,
    required this.isOnline,
    required Future<SharedPreferences> Function() prefsLoader,
    Stream<AuthState>? authEvents,
    DateTime Function()? clock,
    this.autoRefreshInterval = const Duration(hours: 2),
    this.verifyRetryInterval = const Duration(minutes: 5),
    this.heartbeatInterval = const Duration(minutes: 1),
  }) : _prefsLoader = prefsLoader,
       _authEvents = authEvents,
       _clock = clock ?? DateTime.now;

  static const leaseDuration = Duration(hours: 12);
  static const maxPinAttempts = 5;
  static const pinLockout = Duration(minutes: 1);
  static const pinIterations = 60000;
  static const minPinLength = 4;
  static const maxPinLength = 6;

  static String leaseStorageKey(String scope) =>
      'merchant_pos_offline_lease_v1:$scope';
  static String pinStorageKey(String scope) =>
      'merchant_pos_offline_pin_v1:$scope';

  final String scope;
  final String staffId;
  final StaffRole role;
  final Future<PosOfflineVerifyResult> Function() verify;
  final Future<bool> Function() isOnline;
  final Future<SharedPreferences> Function() _prefsLoader;
  final Stream<AuthState>? _authEvents;
  final DateTime Function() _clock;
  final Duration autoRefreshInterval;
  final Duration verifyRetryInterval;
  final Duration heartbeatInterval;

  SharedPreferences? _prefs;
  StreamSubscription<AuthState>? _authSub;
  Timer? _heartbeat;
  bool _disposed = false;
  bool _checking = true;
  bool _verifying = false;
  PosOfflineLease? _lease;
  PosOfflinePinCredential? _pin;
  bool _granted = false;
  bool _signInRequired = false;
  int _pinFailures = 0;
  DateTime? _pinLockedUntil;
  DateTime? _lastVerifyAttempt;
  Future<PosOfflineVerifyResult>? _verifyInFlight;
  Future<void>? _initializing;

  bool get checking => _checking;
  bool get verifying => _verifying;
  PosOfflineLease? get lease => _lease;
  bool get pinConfigured => _pin != null;

  /// A definitive server rejection was seen; sign in online again.
  bool get signInRequired => _signInRequired;

  /// True when the cashier may start or confirm offline POS actions now.
  bool get canOperate =>
      !_disposed && !_signInRequired && _granted && _leaseIsCurrent(_clock());

  /// True when offline operations are currently refused (once checking ends).
  bool get locked => !_checking && !canOperate;

  Duration? get pinLockRemaining {
    final until = _pinLockedUntil;
    if (until == null) return null;
    final remaining = until.difference(_clock());
    return remaining.isNegative || remaining == Duration.zero
        ? null
        : remaining;
  }

  int get pinAttemptsRemaining {
    if (_pinLockRemainingActive) return 0;
    final remaining = maxPinAttempts - _pinFailures;
    return remaining < 0 ? 0 : remaining;
  }

  bool get _pinLockRemainingActive => pinLockRemaining != null;

  bool _leaseIsCurrent(DateTime now) =>
      _lease?.isValidFor(staffId: staffId, role: role, now: now) ?? false;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    unawaited(_authSub?.cancel());
    _authSub = null;
    _heartbeat?.cancel();
    _heartbeat = null;
    super.dispose();
  }

  Future<void> initialize() => _initializing ??= _start();

  Future<void> _start() async {
    try {
      final prefs = await _prefsLoader();
      if (_disposed) return;
      _prefs = prefs;
      _loadStoredState(prefs);
    } catch (_) {
      // Local storage is optional: online verification still works, but the
      // lease and PIN cannot be persisted.
    }
    if (_disposed) return;
    _authSub = _authEvents?.listen(_onAuthEvent, onError: (Object _) {});
    _heartbeat = Timer.periodic(heartbeatInterval, (_) => _heartbeatTick());
    _checking = false;
    _notify();
    if (_disposed) return;
    await _attemptVerify(force: false);
  }

  void _loadStoredState(SharedPreferences prefs) {
    _lease = PosOfflineLease.fromJsonString(
      prefs.getString(leaseStorageKey(scope)),
    );
    _pin = PosOfflinePinCredential.fromJsonString(
      prefs.getString(pinStorageKey(scope)),
    );
    _pinFailures = _pin?.failures ?? 0;
    final lockedUntilMs = _pin?.lockedUntilMs;
    _pinLockedUntil = lockedUntilMs == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(lockedUntilMs, isUtc: true);
    _signInRequired = false;
    final now = _clock();
    if (!_leaseIsCurrent(now)) {
      // Expired, another cashier's, or another role's lease. Never trusted.
      _granted = false;
      return;
    }
    // With a PIN configured, every offline cold start needs the PIN. Without
    // one, keep the legacy valid-lease path. This load never renews the lease.
    _granted = _pin == null;
  }

  void _onAuthEvent(AuthState state) {
    if (_disposed) return;
    switch (state.event) {
      case AuthChangeEvent.signedIn:
        final user = state.session?.user;
        if (user == null ||
            user.id != staffId ||
            _eventRole(user) != role ||
            !role.canAccessPos) {
          return;
        }
        unawaited(_grantFromVerification());
      case AuthChangeEvent.tokenRefreshed:
        final user = state.session?.user;
        if (user == null || user.id != staffId || _eventRole(user) != role) {
          return;
        }
        // recoverSession can emit tokenRefreshed from a locally restored,
        // unexpired session with no server contact. Never treat the event
        // itself as verification; confirm with a real server call instead.
        unawaited(_attemptVerify(force: true));
      case AuthChangeEvent.signedOut:
        unawaited(_handleSignedOut());
      default:
        // initialSession restores from disk and must never grant or renew
        // access; other events do not prove a live server verification either.
        break;
    }
  }

  StaffRole? _eventRole(User user) {
    final raw = user.appMetadata['role'];
    return raw is String ? StaffRoleExtension.fromString(raw) : null;
  }

  Future<void> _grantFromVerification() async {
    if (_disposed) return;
    _signInRequired = false;
    await _grant(_clock());
  }

  Future<void> _handleSignedOut() async {
    _granted = false;
    // A server-side rejection signs out from inside refreshSession; keep PIN
    // unlock blocked until a fresh online sign-in clears this flag.
    _signInRequired = true;
    _lease = null;
    _notify();
    await _removeLease();
  }

  Future<void> _grant(DateTime now) async {
    if (_disposed) return;
    final lease = PosOfflineLease(
      staffId: staffId,
      role: role,
      expiresAt: now.add(leaseDuration),
    );
    _lease = lease;
    _granted = true;
    _signInRequired = false;
    _notify();
    await _persistLease(lease);
  }

  Future<void> _persistLease(PosOfflineLease lease) async {
    final prefs = _prefs;
    if (prefs == null || _disposed) return;
    try {
      await prefs.setString(leaseStorageKey(scope), jsonEncode(lease.toJson()));
    } catch (_) {
      // Storage failure leaves the in-memory lease usable this process.
    }
  }

  Future<void> _removeLease() async {
    final prefs = _prefs;
    if (prefs == null) return;
    try {
      await prefs.remove(leaseStorageKey(scope));
    } catch (_) {}
  }

  /// Check online and verify when the lease is missing/expiring. [force]
  /// bypasses the retry throttle (connectivity change or user retry).
  Future<PosOfflineVerifyResult?> verifyIfNeeded({bool force = false}) async {
    await initialize();
    if (_disposed) return null;
    return _attemptVerify(force: force);
  }

  /// Unconditional server verification, bypassing connectivity heuristics.
  Future<PosOfflineVerifyResult> verifyNow() async {
    await initialize();
    if (_disposed) return PosOfflineVerifyResult.unreachable;
    _lastVerifyAttempt = _clock();
    return _verifyOnce();
  }

  Future<PosOfflineVerifyResult?> _attemptVerify({required bool force}) async {
    if (_disposed) return null;
    if (_signInRequired && !force) return null;
    final now = _clock();
    if (!force) {
      if (canOperate && _leaseRemaining(now) > autoRefreshInterval) return null;
      final last = _lastVerifyAttempt;
      if (last != null && now.difference(last) < verifyRetryInterval) {
        return null;
      }
    }
    bool online;
    try {
      online = await isOnline();
    } catch (_) {
      online = false;
    }
    if (!online || _disposed) return null;
    _lastVerifyAttempt = _clock();
    return _verifyOnce();
  }

  Duration _leaseRemaining(DateTime now) {
    final lease = _lease;
    if (lease == null) return Duration.zero;
    final remaining = lease.expiresAt.difference(now);
    return remaining.isNegative ? Duration.zero : remaining;
  }

  Future<PosOfflineVerifyResult> _verifyOnce() {
    final existing = _verifyInFlight;
    if (existing != null) return existing;
    final future = _runVerify();
    _verifyInFlight = future;
    future.whenComplete(() {
      if (identical(_verifyInFlight, future)) _verifyInFlight = null;
    });
    return future;
  }

  Future<PosOfflineVerifyResult> _runVerify() async {
    if (_disposed) return PosOfflineVerifyResult.unreachable;
    _verifying = true;
    _notify();
    PosOfflineVerifyResult result;
    try {
      result = await verify();
    } catch (_) {
      result = PosOfflineVerifyResult.unreachable;
    }
    if (_disposed) return result;
    switch (result) {
      case PosOfflineVerifyResult.verified:
        await _grant(_clock());
      case PosOfflineVerifyResult.rejected:
        _granted = false;
        _signInRequired = true;
        _lease = null;
        _notify();
        await _removeLease();
      case PosOfflineVerifyResult.unreachable:
        break;
    }
    if (_disposed) return result;
    _verifying = false;
    _notify();
    return result;
  }

  void _heartbeatTick() {
    if (_disposed) return;
    final now = _clock();
    if (_granted && !_leaseIsCurrent(now)) {
      _granted = false;
      _notify();
    }
    final until = _pinLockedUntil;
    if (until != null && !until.isAfter(now)) {
      _pinLockedUntil = null;
      _notify();
    }
    if (_verifying) return;
    final shouldVerify =
        !canOperate || _leaseRemaining(now) <= autoRefreshInterval;
    if (shouldVerify) unawaited(_attemptVerify(force: false));
  }

  void _refreshPinLockout() {
    final until = _pinLockedUntil;
    if (until != null && !until.isAfter(_clock())) {
      _pinLockedUntil = null;
    }
  }

  Future<PosOfflinePinSetupResult> setPin(String pin) async {
    await initialize();
    if (!isValidPosPin(pin)) return PosOfflinePinSetupResult.invalidPin;
    if (_pin != null) return PosOfflinePinSetupResult.alreadyConfigured;
    // A new PIN must not become a way out of an expired lock: only set it
    // while this cashier holds verified access.
    if (!canOperate || _signInRequired) {
      return PosOfflinePinSetupResult.notVerified;
    }
    await _storeNewPin(pin);
    return PosOfflinePinSetupResult.saved;
  }

  Future<PosOfflinePinUnlockResult> unlockWithPin(String pin) async {
    await initialize();
    if (_disposed) return PosOfflinePinUnlockResult.notConfigured;
    final credential = _pin;
    if (credential == null) return PosOfflinePinUnlockResult.notConfigured;
    if (_signInRequired) return PosOfflinePinUnlockResult.signInRequired;
    _refreshPinLockout();
    if (_pinLockedUntil != null) {
      _notify();
      return PosOfflinePinUnlockResult.lockedOut;
    }
    if (!_matchesPin(credential, pin)) {
      await _recordPinFailure();
      return _pinLockedUntil != null
          ? PosOfflinePinUnlockResult.lockedOut
          : PosOfflinePinUnlockResult.wrongPin;
    }
    final now = _clock();
    _pinFailures = 0;
    _pinLockedUntil = null;
    final reset = PosOfflinePinCredential(
      salt: credential.salt,
      hash: credential.hash,
      iterations: credential.iterations,
    );
    _pin = reset;
    await _persistPin(reset);
    if (_disposed) return PosOfflinePinUnlockResult.unlocked;
    await _grant(now);
    return PosOfflinePinUnlockResult.unlocked;
  }

  Future<PosOfflinePinChangeResult> changePin({
    required String currentPin,
    required String newPin,
  }) async {
    await initialize();
    if (!isValidPosPin(newPin)) return PosOfflinePinChangeResult.invalidPin;
    final credential = _pin;
    if (credential == null) return PosOfflinePinChangeResult.notConfigured;
    if (_signInRequired) return PosOfflinePinChangeResult.notVerified;
    _refreshPinLockout();
    if (_pinLockedUntil != null) return PosOfflinePinChangeResult.lockedOut;
    if (!_matchesPin(credential, currentPin)) {
      await _recordPinFailure();
      return _pinLockedUntil != null
          ? PosOfflinePinChangeResult.lockedOut
          : PosOfflinePinChangeResult.wrongCurrentPin;
    }
    await _storeNewPin(newPin);
    return PosOfflinePinChangeResult.changed;
  }

  /// Resets a forgotten PIN after a real server verification.
  Future<PosOfflinePinChangeResult> resetPinOnline(String newPin) async {
    await initialize();
    if (!isValidPosPin(newPin)) return PosOfflinePinChangeResult.invalidPin;
    final result = await verifyNow();
    if (result != PosOfflineVerifyResult.verified || _disposed) {
      return PosOfflinePinChangeResult.notVerified;
    }
    await _storeNewPin(newPin);
    return PosOfflinePinChangeResult.changed;
  }

  bool _matchesPin(PosOfflinePinCredential credential, String pin) {
    try {
      final salt = base64Decode(credential.salt);
      final expected = base64Decode(credential.hash);
      final actual = derivePosPinHash(
        pin: pin,
        salt: salt,
        iterations: credential.iterations,
      );
      return constantTimeEquals(actual, expected);
    } catch (_) {
      return false;
    }
  }

  Future<void> _recordPinFailure() async {
    final credential = _pin;
    if (credential == null) return;
    var failures = _pinFailures + 1;
    DateTime? lockedUntil;
    if (failures >= maxPinAttempts) {
      failures = 0;
      lockedUntil = _clock().add(pinLockout);
    }
    _pinFailures = failures;
    _pinLockedUntil = lockedUntil;
    final updated = PosOfflinePinCredential(
      salt: credential.salt,
      hash: credential.hash,
      iterations: credential.iterations,
      failures: failures,
      lockedUntilMs: lockedUntil?.millisecondsSinceEpoch,
    );
    _pin = updated;
    _notify();
    await _persistPin(updated);
  }

  Future<void> _storeNewPin(String pin) async {
    final salt = generatePosPinSalt();
    final credential = PosOfflinePinCredential(
      salt: base64Encode(salt),
      hash: base64Encode(
        derivePosPinHash(pin: pin, salt: salt, iterations: pinIterations),
      ),
      iterations: pinIterations,
    );
    _pin = credential;
    _pinFailures = 0;
    _pinLockedUntil = null;
    _notify();
    await _persistPin(credential);
  }

  Future<void> _persistPin(PosOfflinePinCredential credential) async {
    final prefs = _prefs;
    if (prefs == null) return;
    try {
      await prefs.setString(
        pinStorageKey(scope),
        jsonEncode(credential.toJson()),
      );
    } catch (_) {}
  }
}
