// Opt-in, launched three times by scripts/pos-offline-journey.test.mjs.
// Each invocation has a new Dart VM and reopens the same on-disk Hive data.
// Only an ephemeral loopback API and byte-capturing printer are permitted.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_service.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_store.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_api_client.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_cart.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_models.dart';
import 'package:madkrapow_merchant/features/printing/data/escpos_printer.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class _Backend extends Mock implements SupabaseClient {}

class _Auth extends Mock implements GoTrueClient {}

class _Session extends Mock implements Session {}

class _Cashier extends Mock implements User {}

void main() {
  final env = Platform.environment;
  final phase = env['POS_PROBE_PHASE'];
  if (phase == null) return;

  test('durable register on loopback: $phase', () async {
    expect(phase, isIn(['offline', 'lost-ack', 'recover']));
    const staffId = '99999999-9999-4999-8999-999999999999';
    final key = env['POS_PROBE_UUID']!;
    final disk = env['POS_PROBE_TMP']!;
    expect(disk, contains('madkrapow-pos-test-'));
    Hive.init(disk);
    addTearDown(Hive.close);
    final backend = _Backend();
    final auth = _Auth();
    final user = _Cashier();
    final session = _Session();
    when(() => backend.auth).thenReturn(auth);
    when(() => auth.currentUser).thenReturn(user);
    when(() => user.id).thenReturn(staffId);
    when(() => auth.currentSession).thenReturn(session);
    when(() => session.accessToken).thenReturn('synthetic-test-only');
    when(() => session.isExpired).thenReturn(false);

    final httpClient = http.Client();
    addTearDown(httpClient.close);
    final api = PosApiClient(
      backend,
      httpClient: MockClient((request) async {
        // Never forward to the URL or credentials from the app configuration.
        expect(request.url.path, '/api/pos/orders');
        expect(request.method, 'POST');
        if (phase == 'offline') throw const SocketException('WAN disconnected');
        final target = Uri.http(
          '127.0.0.1:${env['POS_PROBE_HTTP']}',
          '/api/pos/orders',
        );
        final safe = http.Request('POST', target)
          ..followRedirects = false
          ..headers['Content-Type'] = 'application/json'
          ..bodyBytes = request.bodyBytes;
        return http.Response.fromStream(await httpClient.send(safe));
      }),
    );
    final printer = EscPosPrinter();
    final settings = PrinterSettings(
      host: '127.0.0.1',
      port: int.parse(env['POS_PROBE_TCP']!),
    );
    final store = OfflinePosStore('fixture:$staffId');
    final service = OfflinePosService(
      store: store,
      staffId: staffId,
      createId: () => key,
      clock: () => DateTime.parse(env['POS_PROBE_SOLD_AT']!),
      isCurrentSession: () => true,
      sendSale: (sale) => api.syncRecordedSale(sale.body),
      sendPrint: (bytes) => printer.printBytes(settings, bytes),
    );
    addTearDown(service.dispose);
    await service.initialize();
    expect(service.ready, isTrue);
    if (phase == 'offline') {
      final prepared = await service.reserveTender(
        cart: const [
          PosCartLine(
            key: 'meal',
            item: PosMenuItem(
              id: '11111111-1111-4111-8111-111111111111',
              name: 'Synthetic Rice Bowl',
              priceCents: 1250,
              description: null,
              imageUrl: null,
              isAvailable: true,
              categoryId: 'meal',
              sortOrder: 0,
            ),
            quantity: 1,
            modifiers: [],
            notes: '',
          ),
        ],
        orderType: PosOrderType.takeAway,
        customerName: 'Walk-in',
        orderNotes: 'Pack separately',
        includeCutlery: true,
        printLocally: true,
      );
      expect((await store.get(key))!.state, OfflineSaleState.awaitingCash);
      await service.confirmTender(prepared.id);
    }
    expect((await store.get(key))!.state, OfflineSaleState.pending);
    await service.runPendingPrints();
    await service.syncPending();
    final saved = (await store.get(key))!;
    expect(saved.hasUnresolvedPrint, isFalse);
    if (phase == 'recover') {
      expect(saved.state, OfflineSaleState.synced);
      expect(saved.serverCode, isNotEmpty);
      expect(service.pendingCount, 0);
    } else {
      expect(saved.state, OfflineSaleState.pending);
      expect(service.pendingCount, 1);
    }
  });
}
