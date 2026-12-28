import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/constants/roles.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_offline_lease.dart';
import 'package:madkrapow_merchant/features/pos/providers/offline_pos_providers.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class MockUser extends Mock implements User {}

MockUser _user(String id, String role) {
  final user = MockUser();
  when(() => user.id).thenReturn(id);
  when(() => user.appMetadata).thenReturn(<String, dynamic>{'role': role});
  return user;
}

Future<PosOfflineVerifyResult> _verify({
  required Future<User?> Function() getUser,
  Future<User?> Function()? refreshSession,
}) {
  return verifyPosOfflineSessionWith(
    staffId: 'staff-1',
    role: StaffRole.cashier,
    getUser: getUser,
    refreshSession:
        refreshSession ?? () async => throw StateError('unexpected refresh'),
  );
}

void main() {
  group('verifyPosOfflineSessionWith', () {
    test('accepts a matching staff member and POS role', () async {
      expect(
        await _verify(
          getUser: () async => _user('staff-1', 'cashier'),
        ),
        PosOfflineVerifyResult.verified,
      );
    });

    test('rejects a matching cashier session for the wrong staff ID', () async {
      expect(
        await _verify(
          getUser: () async => _user('staff-2', 'cashier'),
        ),
        PosOfflineVerifyResult.rejected,
      );
    });

    test('rejects a matching staff member with a different role', () async {
      expect(
        await _verify(
          getUser: () async => _user('staff-1', 'admin'),
        ),
        PosOfflineVerifyResult.rejected,
      );
    });

    test('rejects roles without POS access even when staff ID matches', () async {
      expect(
        await verifyPosOfflineSessionWith(
          staffId: 'staff-1',
          role: StaffRole.kitchen,
          getUser: () async => _user('staff-1', 'kitchen'),
          refreshSession: () async => null,
        ),
        PosOfflineVerifyResult.rejected,
      );
    });

    test('rejects when the server returns no user', () async {
      expect(
        await _verify(getUser: () async => null),
        PosOfflineVerifyResult.rejected,
      );
    });

    test('refreshes once after a 401 and accepts the refreshed user', () async {
      var refreshed = false;
      expect(
        await _verify(
          getUser: () async =>
              throw AuthApiException('expired', statusCode: '401'),
          refreshSession: () async {
            refreshed = true;
            return _user('staff-1', 'cashier');
          },
        ),
        PosOfflineVerifyResult.verified,
      );
      expect(refreshed, isTrue);
    });

    test('rejects when the refresh after a 401 is definitively refused', () async {
      expect(
        await _verify(
          getUser: () async =>
              throw AuthApiException('expired', statusCode: '401'),
          refreshSession: () async =>
              throw AuthApiException('revoked', statusCode: '403'),
        ),
        PosOfflineVerifyResult.rejected,
      );
    });

    test('treats a refresh transport failure as unreachable', () async {
      expect(
        await _verify(
          getUser: () async =>
              throw AuthApiException('expired', statusCode: '401'),
          refreshSession: () async =>
              throw AuthRetryableFetchException(message: 'offline'),
        ),
        PosOfflineVerifyResult.unreachable,
      );
    });

    test('treats a refresh timeout as unreachable', () async {
      expect(
        await _verify(
          getUser: () async =>
              throw AuthApiException('expired', statusCode: '401'),
          refreshSession: () async => throw TimeoutException('slow'),
        ),
        PosOfflineVerifyResult.unreachable,
      );
    });

    for (final status in ['408', '429', '500', '502', '503']) {
      test('keeps the lease when getUser fails with HTTP $status', () async {
        var refreshed = false;
        expect(
          await _verify(
            getUser: () async =>
                throw AuthApiException('temporary', statusCode: status),
            refreshSession: () async {
              refreshed = true;
              return _user('staff-1', 'cashier');
            },
          ),
          PosOfflineVerifyResult.unreachable,
        );
        expect(refreshed, isFalse);
      });

      test('keeps the lease when refresh fails with HTTP $status', () async {
        expect(
          await _verify(
            getUser: () async =>
                throw AuthApiException('expired', statusCode: '401'),
            refreshSession: () async =>
                throw AuthApiException('temporary', statusCode: status),
          ),
          PosOfflineVerifyResult.unreachable,
        );
      });
    }

    for (final status in ['400', '403', '404']) {
      test('rejects when getUser fails with HTTP $status', () async {
        expect(
          await _verify(
            getUser: () async =>
                throw AuthApiException('refused', statusCode: status),
          ),
          PosOfflineVerifyResult.rejected,
        );
      });
    }

    test('treats transport failures and timeouts as unreachable', () async {
      expect(
        await _verify(
          getUser: () async =>
              throw AuthRetryableFetchException(message: 'offline'),
        ),
        PosOfflineVerifyResult.unreachable,
      );
      expect(
        await _verify(getUser: () async => throw TimeoutException('slow')),
        PosOfflineVerifyResult.unreachable,
      );
      expect(
        await _verify(getUser: () async => throw Exception('unexpected')),
        PosOfflineVerifyResult.unreachable,
      );
    });

    test('treats status-less auth errors as retryable and 4xx as rejected', () async {
      expect(
        await _verify(
          getUser: () async => throw const AuthException('network unknown'),
        ),
        PosOfflineVerifyResult.unreachable,
      );
      expect(
        await _verify(
          getUser: () async =>
              throw const AuthException('rate limited', statusCode: '429'),
        ),
        PosOfflineVerifyResult.unreachable,
      );
      expect(
        await _verify(
          getUser: () async =>
              throw const AuthException('bad request', statusCode: '400'),
        ),
        PosOfflineVerifyResult.rejected,
      );
    });
  });
}
