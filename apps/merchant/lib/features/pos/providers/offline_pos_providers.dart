import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../config/env.dart';
import '../../../core/constants/roles.dart';
import '../../../core/providers/supabase_provider.dart';
import '../../auth/providers/admin_auth_providers.dart';
import '../../printing/providers/printer_providers.dart';
import '../data/offline_pos_service.dart';
import '../data/offline_pos_store.dart';
import '../data/pos_offline_access.dart';
import '../data/pos_offline_lease.dart';
import 'pos_providers.dart';

/// Bind the offline POS data (and lease/PIN) to the project/API target and
/// staff ID so it can never flow to another build or cashier.
String posOfflineScopeFor(String staffId) => base64Url.encode(
  utf8.encode('${AppEnv.supabaseUrl}|${AppEnv.webApiUrl}|$staffId'),
);

final offlinePosStoreProvider = Provider<OfflinePosStore?>((ref) {
  final staffId = ref.watch(currentUserProvider.select((user) => user?.id));
  if (staffId == null) return null;
  return OfflinePosStore(posOfflineScopeFor(staffId));
});

/// Real server verification of the signed-in cashier. Never trusts a session
/// restored from disk on its own: it calls the Auth server, refreshing an
/// expired access token once. Network failures are [unreachable] and leave the
/// cached lease untouched; definitive refusals are [rejected].
Future<PosOfflineVerifyResult> verifyPosOfflineSession(
  SupabaseClient supabase, {
  required String staffId,
  required StaffRole role,
}) {
  const timeout = Duration(seconds: 5);
  return verifyPosOfflineSessionWith(
    staffId: staffId,
    role: role,
    getUser: () async =>
        (await supabase.auth.getUser().timeout(timeout)).user,
    refreshSession: () async =>
        (await supabase.auth.refreshSession().timeout(timeout)).user,
  );
}

/// Testable core of [verifyPosOfflineSession]. Only a definitive refusal from
/// the server rejects the cached lease; timeouts, transport failures and
/// retryable HTTP statuses are reported as [unreachable].
Future<PosOfflineVerifyResult> verifyPosOfflineSessionWith({
  required String staffId,
  required StaffRole role,
  required Future<User?> Function() getUser,
  required Future<User?> Function() refreshSession,
}) async {
  try {
    User? user;
    try {
      user = await getUser();
    } on AuthApiException catch (error) {
      if (_isRetryableAuthStatus(error.statusCode)) {
        return PosOfflineVerifyResult.unreachable;
      }
      if (error.statusCode != '401') {
        return PosOfflineVerifyResult.rejected;
      }
      user = await refreshSession();
    }
    if (user == null) return PosOfflineVerifyResult.rejected;
    final rawRole = user.appMetadata['role'];
    final verifiedRole = rawRole is String
        ? StaffRoleExtension.fromString(rawRole)
        : null;
    if (user.id == staffId && verifiedRole == role && role.canAccessPos) {
      return PosOfflineVerifyResult.verified;
    }
    return PosOfflineVerifyResult.rejected;
  } on AuthRetryableFetchException {
    return PosOfflineVerifyResult.unreachable;
  } on TimeoutException {
    return PosOfflineVerifyResult.unreachable;
  } on AuthApiException catch (error) {
    return _isRetryableAuthStatus(error.statusCode)
        ? PosOfflineVerifyResult.unreachable
        : PosOfflineVerifyResult.rejected;
  } on AuthException catch (error) {
    final status = error.statusCode;
    if (status == null || _isRetryableAuthStatus(status)) {
      return PosOfflineVerifyResult.unreachable;
    }
    return PosOfflineVerifyResult.rejected;
  } catch (_) {
    return PosOfflineVerifyResult.unreachable;
  }
}

bool _isRetryableAuthStatus(String? statusCode) {
  final code = int.tryParse(statusCode ?? '');
  return code == 408 || code == 429 || (code != null && code >= 500);
}

/// Offline POS lease + local PIN for the signed-in cashier. Null when nobody
/// with POS access is signed in.
final posOfflineLeaseProvider =
    ChangeNotifierProvider<PosOfflineLeaseController?>((ref) {
      final staffId = ref.watch(currentUserProvider.select((user) => user?.id));
      final role = ref.watch(staffRoleProvider);
      if (staffId == null || role == null || !role.canAccessPos) return null;
      final supabase = ref.watch(supabaseProvider);
      final controller = PosOfflineLeaseController(
        scope: posOfflineScopeFor(staffId),
        staffId: staffId,
        role: role,
        verify: () =>
            verifyPosOfflineSession(supabase, staffId: staffId, role: role),
        isOnline: () async {
          final links = await Connectivity().checkConnectivity();
          return links.isNotEmpty &&
              links.any((link) => link != ConnectivityResult.none);
        },
        prefsLoader: SharedPreferences.getInstance,
        authEvents: supabase.auth.onAuthStateChange,
      );
      unawaited(controller.initialize());
      return controller;
    });

final offlinePosServiceProvider = ChangeNotifierProvider<OfflinePosService?>((
  ref,
) {
  final store = ref.watch(offlinePosStoreProvider);
  final staffId = ref.watch(currentUserProvider.select((user) => user?.id));
  final role = ref.watch(staffRoleProvider);
  if (store == null || staffId == null || role?.canAccessPos != true) {
    return null;
  }
  final api = ref.watch(posApiClientProvider);
  final supabase = ref.watch(supabaseProvider);
  // Select by identity so lease notifications do not rebuild the service;
  // the service listens to the controller directly instead.
  final lease = ref.watch(posOfflineLeaseProvider.select((value) => value));
  final service = OfflinePosService(
    store: store,
    staffId: staffId,
    isCurrentSession: () =>
        supabase.auth.currentUser?.id == staffId &&
        ref.read(currentUserProvider)?.id == staffId &&
        ref.read(staffRoleProvider)?.canAccessPos == true,
    canRecordOfflineSale: lease == null ? null : () => lease.canOperate,
    offlineLeaseChecking: lease == null
        ? null
        : () => lease.checking || lease.verifying,
    offlineLeaseListenable: lease,
    sendSale: (sale) => api.syncRecordedSale(sale.body),
    sendPrint: (bytes) {
      final settings = ref.read(printerSettingsProvider);
      if (!settings.isConfigured) {
        throw StateError('The local printer is not configured.');
      }
      return ref.read(escPosPrinterProvider).printBytes(settings, bytes);
    },
  );
  return service;
});

/// Mount once per signed-in cashier, even on tabs other than POS. Network hints
/// trigger retry promptly; the timer also covers internet changes on the same
/// Wi-Fi, because a local Wi-Fi connection does not prove internet access.
final offlinePosWorkerProvider = Provider<void>((ref) {
  final service = ref.watch(offlinePosServiceProvider.notifier);
  if (service == null) return;
  var active = true;
  Future<void> tick({bool forceVerify = false}) async {
    if (!active) return;
    try {
      await service.initialize();
      if (!active) return;
      if (!service.ready) return;
      final links = await Connectivity().checkConnectivity();
      if (links.isEmpty ||
          links.every((link) => link == ConnectivityResult.none)) {
        return;
      }
      final lease = service.requiresOfflineLease
          ? ref.read(posOfflineLeaseProvider)
          : null;
      await Future.wait<void>([
        if (lease != null)
          lease.verifyIfNeeded(force: forceVerify).then((_) {}),
        service.syncPending(),
        service.runPendingPrints(),
      ]);
    } catch (_) {
      // Durable entries survive failures; a later tick or cashier can retry.
    }
  }

  scheduleMicrotask(tick);
  final timer = Timer.periodic(const Duration(seconds: 25), (_) {
    unawaited(tick());
  });
  final network = Connectivity().onConnectivityChanged.listen((_) {
    unawaited(tick(forceVerify: true));
  }, onError: (Object _) {});
  ref.onDispose(() {
    active = false;
    timer.cancel();
    unawaited(network.cancel());
  });
});

final offlinePosConnectivityProvider = StreamProvider.autoDispose<bool>((
  ref,
) async* {
  final network = Connectivity();
  bool offline(List<ConnectivityResult> value) =>
      value.isNotEmpty &&
      value.every((item) => item == ConnectivityResult.none);
  yield offline(await network.checkConnectivity());
  yield* network.onConnectivityChanged.map(offline).distinct();
});
