import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_service.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_store.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_api_client.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_cart.dart';
import 'package:madkrapow_merchant/features/pos/models/pos_models.dart';
import 'package:madkrapow_merchant/features/printing/data/escpos_printer.dart';
import 'package:madkrapow_merchant/features/printing/data/printer_settings.dart';

const id = '109b10cc-426b-4391-b350-657dd6e7730f';
const staff = '78f86c5a-3e34-46ed-97a0-51ca682eb6cc';
const cart = [
  PosCartLine(
    key: 'meal',
    item: PosMenuItem(
      id: 'meal',
      name: 'Chicken rice',
      priceCents: 1250,
      description: null,
      imageUrl: null,
      isAvailable: true,
      categoryId: 'fixture-category',
      sortOrder: 0,
    ),
    quantity: 2,
    modifiers: [],
    notes: 'No spoon',
  ),
];

void main() {
  late Directory disk;
  late OfflinePosStore store;
  late Box<String> box;
  late DateTime clock;
  late bool currentCashier;
  late List<OfflinePosService> services;
  late List<List<int>> printed;

  setUp(() async {
    disk = await Directory.systemTemp.createTemp('merchant-pos-fixture-');
    Hive.init(disk.path);
    box = await Hive.openBox<String>('journal');
    store = OfflinePosStore('fixture-store:cashier', open: () async => box);
    clock = DateTime.utc(2026, 12, 13, 15, 59, 58);
    currentCashier = true;
    services = [];
    printed = [];
  });

  tearDown(() async {
    for (final service in services) {
      service.dispose();
    }
    await Hive.close();
    await disk.delete(recursive: true);
  });

  Future<void> restartDisk() async {
    await box.close();
    box = await Hive.openBox<String>('journal');
    store = OfflinePosStore('fixture-store:cashier', open: () async => box);
  }

  OfflinePosService worker({SyncOfflineSale? send, SendOfflinePrint? print}) {
    final service = OfflinePosService(
      store: store,
      staffId: staff,
      sendSale: send ?? (_) async => 'MK-5',
      sendPrint: print ?? (bytes) async => printed.add(bytes),
      isCurrentSession: () => currentCashier,
      createId: () => id,
      clock: () => clock,
    );
    services.add(service);
    return service;
  }

  Future<OfflinePosSale> prepare(OfflinePosService service) =>
      service.reserveTender(
        cart: cart,
        orderType: PosOrderType.takeAway,
        customerName: 'Fixture customer',
        orderNotes: '  Pack separately\nRing bell  ',
        includeCutlery: true,
        printLocally: true,
      );

  test('creates UUIDv4 with no reused identifiers', () {
    final ids = List.generate(256, (_) => offlineTransactionId());
    expect(ids.toSet(), hasLength(256));
    expect(
      ids.every(
        (value) => RegExp(
          r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
        ).hasMatch(value),
      ),
      isTrue,
    );
  });

  test(
    'unconfirmed draft survives restart and never drains or prints',
    () async {
      var outbound = 0;
      final before = worker(
        send: (_) async {
          outbound++;
          return 'MK-5';
        },
      );
      final draft = await prepare(before);
      expect(draft.state, OfflineSaleState.awaitingCash);
      expect(draft.body['recorded_by_staff_id'], staff);
      expect(draft.body['idempotency_key'], id);
      expect(draft.body.containsKey('sold_at'), isFalse);

      await restartDisk();
      final after = worker(
        send: (_) async {
          outbound++;
          return 'MK-5';
        },
      );
      await after.syncPending();
      await after.runPendingPrints();
      expect(outbound, 0);
      expect(printed, isEmpty);
      expect(after.hasUnresolvedTender, isTrue);
      await expectLater(prepare(after), throwsStateError);

      final wrongAccount = OfflinePosStore(
        'fixture-store:someone-else',
        open: () async => box,
      );
      expect(await wrongAccount.list(), isEmpty);

      clock = clock.add(const Duration(minutes: 5));
      final recovered = await after.confirmTender(id, recovering: true);
      expect(recovered.body['notes'], 'Pack separately\nRing bell');
      expect(recovered.body['sold_at'], '2026-12-13T15:59:58.000Z');
      expect(recovered.state, OfflineSaleState.pending);
      await expectLater(after.discardUnpaidDraft(draft), throwsStateError);
    },
  );

  test(
    'offline printing and same-UUID retry survive loss of the first server response',
    () async {
      final attempts = <String>[];
      final committed = <String, String>{};
      bool network = false;
      bool loseResponse = true;
      Future<String> server(OfflinePosSale sale) async {
        attempts.add(jsonEncode(sale.body));
        expect(sale.body['notes'], 'Pack separately\nRing bell');
        if (!network) throw const SocketException('WAN disconnected');
        final code = committed.putIfAbsent(sale.id, () => 'MK-42');
        if (loseResponse) {
          loseResponse = false;
          throw const SocketException('response lost after commit');
        }
        return code;
      }

      final before = worker(send: server);
      await prepare(before);
      await before.confirmTender(id);
      await before.runPendingPrints();
      expect(printed, hasLength(2));
      expect(utf8.decode(printed.first).contains('RM 25.00'), isTrue);
      expect(utf8.decode(printed.last).contains('KITCHEN DOCKET'), isTrue);
      for (final slip in printed) {
        expect(utf8.decode(slip), contains('Note: No spoon'));
        expect(
          utf8.decode(slip),
          contains('Special instructions:\nPack separately\nRing bell'),
        );
      }
      await before.syncPending();
      expect(before.sourceUnreachable, isTrue);
      expect(committed, isEmpty);

      await restartDisk();
      final after = worker(send: server);
      network = true;
      await after.runPendingPrints();
      expect(printed, hasLength(2));
      await after.syncPending();
      expect(committed.length, 1);
      expect(after.pendingCount, 1);
      currentCashier = false;
      await after.syncPending();
      expect(attempts, hasLength(2));
      currentCashier = true;
      await after.syncPending();
      expect(attempts, hasLength(3));
      expect(attempts.toSet(), hasLength(1));
      expect(committed.length, 1);
      final synced = (await store.get(id))!;
      expect(synced.state, OfflineSaleState.synced);
      expect(synced.serverCode, 'MK-42');
      expect(synced.body.containsKey('customer_name'), isFalse);
      expect(synced.body.containsKey('notes'), isFalse);
      expect(synced.lines, isEmpty);
    },
  );

  test(
    'server rejection stays visible, not discarded or silently re-priced',
    () async {
      final service = worker(
        send: (_) async {
          throw const PosApiException(
            message: 'Price differs from the recorded cash payment.',
            statusCode: 409,
          );
        },
      );
      await prepare(service);
      await service.confirmTender(id);
      await service.syncPending();
      final latest = (await store.get(id))!;
      expect(latest.state, OfflineSaleState.review);
      expect(latest.message, contains('recorded cash'));
      expect(latest.totalCents, 2500);
    },
  );

  test(
    'a restarted sending print stays uncertain until a marked manual reprint',
    () async {
      final before = worker();
      await prepare(before);
      final pending = await before.confirmTender(id);
      await store.put(
        pending.progress(
          printJobs: {
            'receipt': OfflinePrintState.sending,
            'kitchen_docket': OfflinePrintState.sent,
          },
        ),
      );
      await restartDisk();
      final restarted = worker();
      await restarted.runPendingPrints();
      expect(printed, isEmpty);
      expect(
        (await store.get(id))!.printJobs['receipt'],
        OfflinePrintState.uncertain,
      );
      await restarted.printJob(id, 'receipt', reprint: true);
      expect(printed, hasLength(1));
      expect(utf8.decode(printed.single), contains('REPRINT - CHECK ORIGINAL'));
      expect(
        (await store.get(id))!.printJobs['receipt'],
        OfflinePrintState.sent,
      );
    },
  );
  test(
    'online QR has a frozen key and no local print intents after restart',
    () async {
      final before = worker();
      final draft = await before.reserveTender(
        cart: cart,
        orderType: PosOrderType.takeAway,
        paymentMethod: PosPaymentMethod.qrPay,
        customerName: 'Fixture QR',
        orderNotes: '  Sauce on side  ',
        includeCutlery: false,
        printLocally: true, // QR cannot take local print ownership.
      );
      expect(draft.body['print_locally'], isFalse);
      expect(draft.body['payment_method'], 'qr_pay');
      expect(draft.body['notes'], 'Sauce on side');
      final paid = await before.confirmTender(id);
      expect(paid.printJobs, isEmpty);
      final frozen = jsonEncode(paid.body);

      await restartDisk();
      clock = clock.add(const Duration(minutes: 30));
      final replay = worker(
        send: (sale) async {
          expect(jsonEncode(sale.body), frozen);
          return 'ALREADY-SAVED';
        },
      );
      await replay.runPendingPrints();
      expect(printed, isEmpty);
      await replay.syncPending();
      expect((await store.get(id))!.serverCode, 'ALREADY-SAVED');
      expect((await store.get(id))!.body['payment_method'], 'qr_pay');
    },
  );
  test(
    'lease gate blocks new actions but keeps syncing, automatic prints and print review working',
    () async {
      var allowed = true;
      var checking = false;
      var seq = 0;
      final sent = <String>[];
      final gate = ValueNotifier<bool>(false);
      final service = OfflinePosService(
        store: store,
        staffId: staff,
        sendSale: (sale) async {
          sent.add(sale.id);
          return 'MK-9';
        },
        sendPrint: (bytes) async => printed.add(bytes),
        isCurrentSession: () => true,
        clock: () => clock,
        createId: () =>
            '${(++seq).toString().padLeft(8, '0')}-0000-4000-8000-000000000000',
        canRecordOfflineSale: () => allowed,
        offlineLeaseChecking: () => checking,
        offlineLeaseListenable: gate,
      );
      services.add(service);
      expect(service.requiresOfflineLease, isTrue);
      expect(service.isOfflineLocked, isFalse);

      final sale = await prepare(service);
      final confirmed = await service.confirmTender(sale.id);
      final draft = await prepare(service);
      expect(service.sales, hasLength(2));

      allowed = false;
      expect(service.isOfflineLocked, isTrue);
      await expectLater(
        prepare(service),
        throwsA(
          isA<StateError>().having(
            (error) => error.message,
            'message',
            contains('Offline session expired'),
          ),
        ),
      );
      await expectLater(service.confirmTender(draft.id), throwsStateError);
      await expectLater(service.discardUnpaidDraft(draft), throwsStateError);
      await expectLater(
        service.printJob(sale.id, 'receipt', reprint: true),
        throwsStateError,
      );
      expect((await store.get(draft.id))?.state, OfflineSaleState.awaitingCash);
      expect(printed, isEmpty);

      var notifications = 0;
      service.addListener(() => notifications++);
      gate.value = true;
      expect(notifications, 1);

      checking = true;
      expect(service.isCheckingOfflineLease, isTrue);
      expect(service.isOfflineLocked, isFalse);
      await expectLater(
        prepare(service),
        throwsA(
          isA<StateError>().having(
            (error) => error.message,
            'message',
            contains('Checking offline POS access'),
          ),
        ),
      );
      checking = false;

      // Syncing and automatic printing stay available while locked.
      await service.syncPending();
      expect(sent, [sale.id]);
      expect((await store.get(sale.id))?.state, OfflineSaleState.synced);
      await service.runPendingPrints();
      expect(printed, hasLength(2));
      var latest = (await store.get(sale.id))!;
      expect(
        latest.printJobs.values.every(
          (state) => state == OfflinePrintState.sent,
        ),
        isTrue,
      );

      // An automatic (non-reprint) pending job can still drain.
      await store.put(
        latest.progress(
          printJobs: {
            ...latest.printJobs,
            'receipt': OfflinePrintState.pending,
          },
        ),
      );
      await service.printJob(sale.id, 'receipt');
      expect(printed, hasLength(3));
      latest = (await store.get(sale.id))!;
      expect(latest.printJobs['receipt'], OfflinePrintState.sent);

      // A print review is not gated, but retrying a rejected sale is.
      await store.put(
        latest.progress(
          state: OfflineSaleState.review,
          message: 'Price differs from the recorded cash payment.',
          printJobs: {
            'receipt': OfflinePrintState.uncertain,
            'kitchen_docket': OfflinePrintState.sent,
          },
        ),
      );
      await service.resolvePrint(sale.id, 'receipt');
      latest = (await store.get(sale.id))!;
      expect(latest.printJobs['receipt'], OfflinePrintState.resolved);
      expect(latest.state, OfflineSaleState.review);

      await expectLater(service.retryReview(sale.id), throwsStateError);
      expect((await store.get(sale.id))?.state, OfflineSaleState.review);

      allowed = true;
      await service.retryReview(sale.id);
      expect((await store.get(sale.id))?.state, OfflineSaleState.synced);
      expect(sent, [sale.id, sale.id]);
      await service.discardUnpaidDraft(draft);
      expect(await store.get(draft.id), isNull);

      await store.put(
        latest.progress(
          state: OfflineSaleState.pending,
          printJobs: {
            'receipt': OfflinePrintState.uncertain,
            'kitchen_docket': OfflinePrintState.sent,
          },
        ),
      );
      await service.printJob(sale.id, 'receipt', reprint: true);
      expect(printed, hasLength(4));
      expect(utf8.decode(printed.last), contains('REPRINT - CHECK ORIGINAL'));
      expect(
        confirmed.printJobs.keys,
        containsAll(['receipt', 'kitchen_docket']),
      );
    },
  );

  test(
    'prints a receipt and docket over local TCP with WAN unreachable',
    () async {
      final printer = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(printer.close);
      final slips = <String>[];
      final received = Completer<void>();
      final listener = printer.listen((socket) async {
        try {
          final bytes = await socket.expand((data) => data).toList();
          slips.add(ascii.decode(bytes));
          if (slips.length == 2 && !received.isCompleted) received.complete();
        } catch (error, stack) {
          if (!received.isCompleted) received.completeError(error, stack);
        } finally {
          await socket.close();
        }
      });
      addTearDown(listener.cancel);
      final settings = PrinterSettings(host: '127.0.0.1', port: printer.port);
      final escPos = EscPosPrinter();
      final service = worker(
        send: (_) async => throw const SocketException('WAN disconnected'),
        print: (bytes) => escPos.printBytes(settings, bytes),
      );
      await prepare(service);
      await service.confirmTender(id);
      await service.runPendingPrints();
      await received.future.timeout(const Duration(seconds: 3));
      await service.syncPending();
      expect(slips.any((text) => text.contains('KITCHEN DOCKET')), isTrue);
      expect(slips.any((text) => text.contains('CASH RECEIPT')), isTrue);
      expect(service.pendingCount, 1);
    },
  );
}
