import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../config/env.dart';
import '../../../core/constants/roles.dart';
import '../../../core/providers/supabase_provider.dart';
import '../../auth/providers/admin_auth_providers.dart';
import '../../printing/providers/printer_providers.dart';
import '../data/offline_pos_service.dart';
import '../data/offline_pos_store.dart';
import 'pos_providers.dart';

final offlinePosStoreProvider = Provider<OfflinePosStore?>((ref) {
  final staffId = ref.watch(currentUserProvider.select((user) => user?.id));
  if (staffId == null) return null;
  // This is a single-store deployment. Bind the data to both the project/API
  // target and staff ID so it can never flow to another build or cashier.
  final scope = base64Url.encode(
    utf8.encode('${AppEnv.supabaseUrl}|${AppEnv.webApiUrl}|$staffId'),
  );
  return OfflinePosStore(scope);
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
  final service = OfflinePosService(
    store: store,
    staffId: staffId,
    isCurrentSession: () =>
        supabase.auth.currentUser?.id == staffId &&
        ref.read(currentUserProvider)?.id == staffId &&
        ref.read(staffRoleProvider)?.canAccessPos == true,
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
  Future<void> tick() async {
    if (!active) return;
    try {
      await service.initialize();
      if (!active) return;
      if (!service.ready) return;
      final links = await Connectivity().checkConnectivity();
      if (links.isNotEmpty &&
          links.every((link) => link == ConnectivityResult.none)) {
        return;
      }
      await Future.wait([service.syncPending(), service.runPendingPrints()]);
    } catch (_) {
      // Durable entries survive failures; a later tick or cashier can retry.
    }
  }

  scheduleMicrotask(tick);
  final timer = Timer.periodic(const Duration(seconds: 25), (_) {
    unawaited(tick());
  });
  final network = Connectivity().onConnectivityChanged.listen((_) {
    unawaited(tick());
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
