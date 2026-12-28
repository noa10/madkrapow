import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../../core/utils/auth_exceptions.dart';
import '../models/pos_cart.dart';
import '../models/pos_models.dart';
import '../models/pos_order_payload.dart';
import 'offline_pos_store.dart';
import 'pos_api_client.dart';
import 'pos_offline_access.dart';

typedef SyncOfflineSale = Future<String> Function(OfflinePosSale sale);
typedef SendOfflinePrint = Future<void> Function(List<int> bytes);

class OfflinePosService extends ChangeNotifier {
  OfflinePosService({
    required this.store,
    required this.staffId,
    required this.sendSale,
    required this.sendPrint,
    required this.isCurrentSession,
    DateTime Function()? clock,
    String Function()? createId,
    this.canRecordOfflineSale,
    this.offlineLeaseChecking,
    this.offlineLeaseListenable,
  }) : _clock = clock ?? DateTime.now,
       _createId = createId ?? offlineTransactionId {
    offlineLeaseListenable?.addListener(_notify);
  }

  final OfflinePosStore store;
  final String staffId;
  final SyncOfflineSale sendSale;
  final SendOfflinePrint sendPrint;
  final bool Function() isCurrentSession;

  /// Extra gate for new offline POS actions (sales, tender, drafts, retries,
  /// manual reprints). Syncing, automatic print draining and print reviews are
  /// never gated by it so saved data is never stranded behind an expired lease.
  final CanRecordOfflineSale? canRecordOfflineSale;
  final OfflineLeaseChecking? offlineLeaseChecking;
  final Listenable? offlineLeaseListenable;
  final DateTime Function() _clock;
  final String Function() _createId;

  List<OfflinePosSale> sales = const [];
  String? storageError;
  String? syncMessage;
  bool syncing = false;
  bool sourceUnreachable = false;
  bool ready = false;
  bool _stopped = false;
  Future<void> _tail = Future<void>.value();
  Future<void>? _initializing;
  Future<void>? _sendingPrints;

  bool get _canOperate => !_stopped && isCurrentSession();

  bool get _canRecord => _canOperate && (canRecordOfflineSale?.call() ?? true);

  /// True when a lease/PIN gate is attached; the POS UI then shows lock state.
  bool get requiresOfflineLease =>
      canRecordOfflineSale != null || offlineLeaseChecking != null;

  bool get isCheckingOfflineLease =>
      requiresOfflineLease &&
      !_stopped &&
      !_canRecord &&
      (offlineLeaseChecking?.call() ?? false);

  /// Attached gate refuses new offline POS actions for the signed-in cashier.
  bool get isOfflineLocked =>
      requiresOfflineLease &&
      !_stopped &&
      isCurrentSession() &&
      !isCheckingOfflineLease &&
      !_canRecord;

  int get pendingCount =>
      sales.where((sale) => sale.state != OfflineSaleState.synced).length;

  bool get hasUnresolvedTender =>
      sales.any((sale) => sale.state == OfflineSaleState.awaitingCash);

  bool get hasUnresolvedPrint => sales.any((sale) => sale.hasUnresolvedPrint);

  void _notify() {
    if (!_stopped) notifyListeners();
  }

  @override
  void dispose() {
    offlineLeaseListenable?.removeListener(_notify);
    _stopped = true;
    super.dispose();
  }

  Future<T> _serial<T>(Future<T> Function() run) {
    final next = _tail.then((_) => run());
    _tail = next.then((_) {}, onError: (Object _, StackTrace _) {});
    return next;
  }

  void _requireSession() {
    if (!_canOperate) {
      throw StateError('Sign back in as the original cashier to continue.');
    }
  }

  void _requireRecord() {
    _requireSession();
    if (!_canRecord) {
      throw StateError(
        isCheckingOfflineLease
            ? 'Checking offline POS access. Try again in a moment.'
            : 'Offline session expired. Enter your offline PIN to continue.',
      );
    }
  }

  Future<void> _load() async {
    sales = List.unmodifiable(await store.list());
    storageError = null;
    _notify();
  }

  Future<void> initialize() async {
    await (_initializing ??=
        _serial(() async {
          _requireSession();
          // A previous process could have sent bytes before it died. Hold these
          // tickets for a cashier, even if the TCP operation never began.
          for (final sale in await store.list()) {
            if (!sale.printJobs.containsValue(OfflinePrintState.sending)) {
              continue;
            }
            await store.put(
              sale.progress(
                printJobs: {
                  for (final entry in sale.printJobs.entries)
                    entry.key: entry.value == OfflinePrintState.sending
                        ? OfflinePrintState.uncertain
                        : entry.value,
                },
                message: sale.message,
              ),
            );
          }
          await _load();
          ready = true;
          _notify();
        }).catchError((Object _) {
          storageError =
              'Local POS storage is unavailable. Do not collect payment.';
          _notify();
        }));
    if (!ready) _initializing = null;
  }

  Future<OfflinePosSale> reserveTender({
    required List<PosCartLine> cart,
    required PosOrderType orderType,
    PosPaymentMethod paymentMethod = PosPaymentMethod.cash,
    required String customerName,
    required bool includeCutlery,
    required bool printLocally,
    String? orderNotes,
    String? tableId,
    String? tableLabel,
    int? pax,
  }) async {
    await initialize();
    return _serial(() async {
      _requireRecord();
      if (!ready) throw StateError(storageError ?? 'Local POS is not ready.');
      if (hasUnresolvedTender) {
        throw StateError(
          'Review the previous payment draft before taking another sale.',
        );
      }
      final id = _createId();
      final sale = OfflinePosSale(
        id: id,
        createdAt: _clock().toUtc(),
        body: {
          ...buildPosOrderPayload(
            items: [
              for (final line in cart)
                {
                  'menu_item_id': line.item.id,
                  'quantity': line.quantity,
                  'modifier_ids': [for (final m in line.modifiers) m.id],
                  if (line.notes.isNotEmpty) 'notes': line.notes,
                },
            ],
            orderType: orderType,
            paymentMethod: paymentMethod,
            tableId: tableId,
            pax: pax,
            customerName: customerName,
            orderNotes: orderNotes,
            includeCutlery: includeCutlery,
          ),
          'idempotency_key': id,
          'recorded_by_staff_id': staffId,
          'expected_total_cents': posCartTotalCents(cart),
          'print_locally':
              printLocally && paymentMethod == PosPaymentMethod.cash,
        },
        lines: [
          for (final line in cart)
            {
              'name': line.item.name,
              'quantity': line.quantity,
              'modifiers': [for (final m in line.modifiers) m.name],
              'notes': line.notes,
              'line_total_cents': posLineTotalCents(
                line.item.priceCents,
                line.modifiers,
                line.quantity,
              ),
            },
        ],
        tableLabel: tableLabel,
        state: OfflineSaleState.awaitingCash,
        printJobs: const {},
      );
      await store.put(sale);
      await _load();
      return sale;
    });
  }

  Future<OfflinePosSale> confirmTender(String id, {bool recovering = false}) =>
      _serial(() async {
        _requireRecord();
        final sale = await store.get(id);
        if (sale == null) throw StateError('Payment draft is unavailable.');
        if (sale.state != OfflineSaleState.awaitingCash) return sale;
        final confirmed = sale.progress(
          state: OfflineSaleState.pending,
          body: {
            ...sale.body,
            'sold_at': (recovering ? sale.createdAt : _clock())
                .toUtc()
                .toIso8601String(),
          },
          printJobs: {
            if (sale.body['print_locally'] == true)
              for (final kind in offlinePrintKinds)
                kind: OfflinePrintState.pending,
          },
        );
        await store.put(confirmed);
        await _load();
        return confirmed;
      });

  Future<void> discardUnpaidDraft(OfflinePosSale sale) => _serial(() async {
    _requireRecord();
    await store.deleteDraft(sale);
    await _load();
  });

  Future<void> retryReview(String id) async {
    await _serial(() async {
      _requireRecord();
      final sale = await store.get(id);
      if (sale?.state == OfflineSaleState.review) {
        // Never change the UUID, recorded cash amount, timestamp or line items.
        await store.put(sale!.progress(state: OfflineSaleState.pending));
        await _load();
      }
    });
    await syncPending();
  }

  Future<void> syncPending() async {
    if (!_canOperate || syncing) return;
    syncing = true;
    _notify();
    try {
      await initialize();
      if (!ready || !_canOperate) return;
      final queue = sales
          .where((s) => s.state == OfflineSaleState.pending)
          .toList();
      for (final sale in queue) {
        if (!_canOperate) return;
        try {
          final code = await sendSale(sale);
          await _saveSync(sale.id, OfflineSaleState.synced, serverCode: code);
          syncMessage = null;
          sourceUnreachable = false;
        } on AuthRequiredException {
          syncMessage =
              'Sign in again as this cashier to sync the saved sales.';
          return;
        } on PosApiException catch (error) {
          if (error.statusCode == 408 ||
              error.statusCode == 429 ||
              error.statusCode >= 500 ||
              error.statusCode < 400) {
            sourceUnreachable = true;
            syncMessage = 'Sales are saved here. Sync will retry.';
            return;
          }
          await _saveSync(
            sale.id,
            OfflineSaleState.review,
            message: error.message,
          );
          sourceUnreachable = false;
        } catch (_) {
          sourceUnreachable = true;
          syncMessage = 'Sales are saved here. Sync will retry.';
          return;
        }
      }
    } finally {
      syncing = false;
      _notify();
    }
  }

  Future<void> _saveSync(
    String id,
    OfflineSaleState state, {
    String? serverCode,
    String? message,
  }) => _serial(() async {
    // A printer update might have been saved while the API request was in flight.
    final latest = await store.get(id);
    if (latest == null) return;
    await store.put(
      latest.progress(state: state, message: message, serverCode: serverCode),
    );
    await _load();
  });

  Future<void> runPendingPrints() async {
    if (!_canOperate) return;
    await (_sendingPrints ??= _drainPrints().whenComplete(() {
      _sendingPrints = null;
    }));
  }

  Future<void> _drainPrints() async {
    await initialize();
    if (!ready || !_canOperate) return;
    final jobs = [
      for (final sale in sales)
        for (final entry in sale.printJobs.entries)
          if (entry.value == OfflinePrintState.pending) (sale.id, entry.key),
    ];
    for (final (id, kind) in jobs) {
      if (!_canOperate) return;
      await printJob(id, kind);
    }
  }

  /// Only explicitly authorised reprints can leave an uncertain state. Every
  /// manual retry is marked REPRINT on paper, including after a lost ack.
  Future<void> printJob(String id, String kind, {bool reprint = false}) async {
    if (!_canOperate) return;
    // Automatic drains keep running for the signed-in cashier even when the
    // lease expired; only a manual reprint is a new POS action.
    if (reprint) _requireRecord();
    final inFlight = await _serial(() async {
      if (!_canOperate) return null;
      final sale = await store.get(id);
      final state = sale?.printJobs[kind];
      if (sale == null ||
          (state != OfflinePrintState.pending &&
              !(reprint && state == OfflinePrintState.uncertain))) {
        return null;
      }
      final next = sale.progress(
        printJobs: {...sale.printJobs, kind: OfflinePrintState.sending},
        printAttempts: {...sale.printAttempts, kind: offlineTransactionId()},
        message: sale.message,
      );
      await store.put(next);
      await _load();
      return next;
    });
    if (inFlight == null) return;
    var outcome = OfflinePrintState.uncertain;
    try {
      _requireSession();
      await sendPrint(buildOfflinePrint(inFlight, kind, reprint: reprint));
      outcome = OfflinePrintState.sent; // TCP handoff, never proof of paper.
    } catch (_) {
      // Could be no socket, partial write, or paper already printed. Without
      // a reliable printer-level acknowledgement these are indistinguishable.
    }
    await _serial(() async {
      final latest = await store.get(id);
      if (latest == null ||
          latest.printAttempts[kind] != inFlight.printAttempts[kind] ||
          latest.printJobs[kind] != OfflinePrintState.sending) {
        return;
      }
      await store.put(
        latest.progress(
          printJobs: {...latest.printJobs, kind: outcome},
          message: latest.message,
        ),
      );
      await _load();
    });
  }

  Future<void> resolvePrint(String id, String kind) => _serial(() async {
    _requireSession();
    final sale = await store.get(id);
    if (sale == null || sale.printJobs[kind] != OfflinePrintState.uncertain) {
      return;
    }
    await store.put(
      sale.progress(
        printJobs: {...sale.printJobs, kind: OfflinePrintState.resolved},
        message: sale.message,
      ),
    );
    await _load();
  });
}

List<int> buildOfflinePrint(
  OfflinePosSale sale,
  String kind, {
  bool reprint = false,
}) {
  final isKitchen = kind == 'kitchen_docket';
  // Classic ESC/POS does not negotiate a Unicode code page. Strip control and
  // unsupported bytes from user-supplied text so notes cannot inject commands.
  String clean(Object? value) => (value?.toString() ?? '')
      .replaceAll(RegExp(r'[\x00-\x1F\x7F]'), ' ')
      .replaceAll(RegExp(r'[^\x20-\x7E]'), '?');
  String price(int cents) => 'RM ${(cents / 100).toStringAsFixed(2)}';
  final soldAt = DateTime.parse(sale.body['sold_at'] as String).toUtc();
  final local = soldAt.add(const Duration(hours: 8));
  final when = local.toIso8601String().substring(0, 16).replaceFirst('T', ' ');
  final table = sale.body['table_id'];
  final text = StringBuffer('MAD KRAPOW\n')
    ..writeln(isKitchen ? 'KITCHEN DOCKET' : 'CASH RECEIPT')
    ..writeln(reprint ? 'REPRINT - CHECK ORIGINAL' : 'LOCALLY RECORDED')
    ..writeln(sale.localCode)
    ..writeln('$when MYT')
    ..writeln(table == null ? 'PICKUP' : 'DINE IN ${clean(sale.tableLabel)}')
    ..writeln(clean(sale.body['customer_name']));
  for (final line in sale.lines) {
    text.writeln('${line['quantity']} x ${clean(line['name'])}');
    for (final option in line['modifiers'] as List) {
      text.writeln('  + ${clean(option)}');
    }
    final notes = clean(line['notes']);
    if (notes.isNotEmpty) text.writeln('  Note: $notes');
    if (!isKitchen) text.writeln(price(line['line_total_cents'] as int));
  }
  final orderNotes = sale.body['notes'];
  if (orderNotes is String && orderNotes.isNotEmpty) {
    text.writeln('Special instructions:');
    for (final line in orderNotes.split(RegExp(r'\r\n?|\n'))) {
      text.writeln(clean(line));
    }
  }
  if (sale.body['include_cutlery'] == true) text.writeln('Include cutlery');
  if (!isKitchen) text.writeln('Cash paid: ${price(sale.totalCents)}');
  return [
    0x1b, 0x40, // Initialize.
    ...ascii.encode(text.toString()),
    0x1b, 0x64, 0x03, // Feed.
    0x1d, 0x56, 0x42, 0x00, // Partial cut.
  ];
}
