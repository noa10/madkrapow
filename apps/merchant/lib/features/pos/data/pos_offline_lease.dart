import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import '../../../core/constants/roles.dart';

const int kPosOfflinePinMinLength = 4;
const int kPosOfflinePinMaxLength = 6;
const int kPosOfflinePinIterations = 60000;

/// Verified staff lease for offline POS use, mirroring the web POS 12-hour
/// lease. It is minted only from a real server verification or a local PIN
/// unlock, and never renewed from a persisted session alone.
class PosOfflineLease {
  const PosOfflineLease({
    required this.staffId,
    required this.role,
    required this.expiresAt,
  });

  final String staffId;
  final StaffRole role;
  final DateTime expiresAt;

  bool isValidFor({
    required String staffId,
    required StaffRole role,
    required DateTime now,
  }) =>
      this.staffId == staffId &&
      this.role == role &&
      role.canAccessPos &&
      expiresAt.isAfter(now);

  Map<String, Object?> toJson() => {
    'v': 1,
    'staff_id': staffId,
    'role': role.name,
    'expires_at_ms': expiresAt.millisecondsSinceEpoch,
  };

  static PosOfflineLease? fromJsonString(String? raw) {
    if (raw == null) return null;
    try {
      final data = jsonDecode(raw);
      if (data is! Map<String, dynamic> || data['v'] != 1) return null;
      final staffId = data['staff_id'];
      final rawRole = data['role'];
      final expiresAtMs = data['expires_at_ms'];
      if (staffId is! String || staffId.isEmpty) return null;
      if (rawRole is! String) return null;
      if (expiresAtMs is! int) return null;
      final role = StaffRoleExtension.fromString(rawRole);
      if (role == null) return null;
      return PosOfflineLease(
        staffId: staffId,
        role: role,
        expiresAt: DateTime.fromMillisecondsSinceEpoch(
          expiresAtMs,
          isUtc: true,
        ),
      );
    } catch (_) {
      return null;
    }
  }
}

/// Local PIN material for offline unlock. Only a salted PBKDF2-HMAC-SHA256
/// hash is persisted; the PIN itself is never stored.
class PosOfflinePinCredential {
  const PosOfflinePinCredential({
    required this.salt,
    required this.hash,
    required this.iterations,
    this.failures = 0,
    this.lockedUntilMs,
  });

  /// Only the app's own derivation cost is accepted; a tampered record must
  /// not be able to dictate an arbitrarily expensive PBKDF2 run.
  static const minIterations = kPosOfflinePinIterations;
  static const maxIterations = kPosOfflinePinIterations;

  final String salt;
  final String hash;
  final int iterations;
  final int failures;
  final int? lockedUntilMs;

  Map<String, Object?> toJson() => {
    'v': 1,
    'salt': salt,
    'hash': hash,
    'iterations': iterations,
    'failures': failures,
    if (lockedUntilMs != null) 'locked_until_ms': lockedUntilMs,
  };

  static PosOfflinePinCredential? fromJsonString(String? raw) {
    if (raw == null) return null;
    try {
      final data = jsonDecode(raw);
      if (data is! Map<String, dynamic> || data['v'] != 1) return null;
      final salt = data['salt'];
      final hash = data['hash'];
      final iterations = data['iterations'];
      final failures = data['failures'] ?? 0;
      final lockedUntilMs = data['locked_until_ms'];
      if (salt is! String || hash is! String || iterations is! int) {
        return null;
      }
      if (iterations < minIterations || iterations > maxIterations) {
        return null;
      }
      if (failures is! int || failures < 0) return null;
      if (lockedUntilMs != null && lockedUntilMs is! int) return null;
      final saltBytes = base64Decode(salt);
      final hashBytes = base64Decode(hash);
      if (saltBytes.length < 8 || saltBytes.length > 64) return null;
      if (hashBytes.length != 32) return null;
      return PosOfflinePinCredential(
        salt: salt,
        hash: hash,
        iterations: iterations,
        failures: failures,
        lockedUntilMs: lockedUntilMs as int?,
      );
    } catch (_) {
      return null;
    }
  }
}

enum PosOfflineVerifyResult {
  /// The server confirmed this staff member and role.
  verified,

  /// The server definitively refused the session or role.
  rejected,

  /// The server could not be reached; keep the cached access state as-is.
  unreachable,
}

enum PosOfflinePinSetupResult {
  saved,
  invalidPin,
  alreadyConfigured,

  /// No active verified lease; setting a PIN requires verified access.
  notVerified,
}

enum PosOfflinePinUnlockResult {
  unlocked,
  wrongPin,
  lockedOut,
  notConfigured,
  signInRequired,
}

enum PosOfflinePinChangeResult {
  changed,
  invalidPin,
  wrongCurrentPin,
  lockedOut,
  notConfigured,
  notVerified,
}

final RegExp _pinDigits = RegExp(
  '^\\d{$kPosOfflinePinMinLength,$kPosOfflinePinMaxLength}\$',
);

/// A PIN is 4 to 6 digits. Longer PINs are rejected rather than truncated.
bool isValidPosPin(String pin) => _pinDigits.hasMatch(pin);

List<int> generatePosPinSalt() {
  final random = Random.secure();
  return List<int>.generate(16, (_) => random.nextInt(256));
}

/// PBKDF2-HMAC-SHA256 with a single 32-byte output block, built on the
/// `crypto` package (which does not ship PBKDF2 itself).
List<int> derivePosPinHash({
  required String pin,
  required List<int> salt,
  required int iterations,
}) {
  if (iterations <= 0) {
    throw ArgumentError.value(iterations, 'iterations', 'Must be positive.');
  }
  final hmac = Hmac(sha256, utf8.encode(pin));
  final block = [...salt, 0, 0, 0, 1];
  var u = hmac.convert(block).bytes;
  final output = List<int>.from(u);
  for (var i = 1; i < iterations; i++) {
    u = hmac.convert(u).bytes;
    for (var j = 0; j < output.length; j++) {
      output[j] ^= u[j];
    }
  }
  return output;
}

/// Runs PBKDF2 off the UI isolate so PIN verification cannot drop frames.
Future<List<int>> derivePosPinHashAsync({
  required String pin,
  required List<int> salt,
  required int iterations,
}) async {
  if (iterations <= 0) {
    throw ArgumentError.value(iterations, 'iterations', 'Must be positive.');
  }
  return compute(_derivePosPinHashTask, <String, Object>{
    'pin': pin,
    'salt': salt,
    'iterations': iterations,
  });
}

List<int> _derivePosPinHashTask(Map<String, Object> input) => derivePosPinHash(
  pin: input['pin'] as String,
  salt: input['salt'] as List<int>,
  iterations: input['iterations'] as int,
);

bool constantTimeEquals(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}
