import 'dart:convert';
import 'dart:math';

import 'package:hive/hive.dart';

enum OfflineSaleState { awaitingCash, pending, synced, review }

enum OfflinePrintState { pending, sending, sent, uncertain, resolved }

const offlinePrintKinds = ['receipt', 'kitchen_docket'];

String offlineTransactionId() {
  final random = Random.secure();
  final bytes = List.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final hex = bytes
      .map((value) => value.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
      '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// One Hive value holds the whole transaction, including both local print
/// intents. A durable 'awaitingCash' draft is deliberately never auto-synced.
class OfflinePosSale {
  const OfflinePosSale({
    required this.id,
    required this.createdAt,
    required this.body,
    required this.lines,
    required this.state,
    required this.printJobs,
    this.printAttempts = const {},
    this.tableLabel,
    this.message,
    this.serverCode,
  });

  final String id;
  final DateTime createdAt;
  final Map<String, dynamic> body;
  final List<Map<String, dynamic>> lines;
  final OfflineSaleState state;
  final Map<String, OfflinePrintState> printJobs;
  final Map<String, String> printAttempts;
  final String? tableLabel;
  final String? message;
  final String? serverCode;

  bool get isCash => body['payment_method'] == 'cash';
  int get totalCents => body['expected_total_cents'] as int;
  String get localCode => 'LOCAL-${id.substring(0, 8).toUpperCase()}';
  bool get hasUnresolvedPrint => printJobs.values.any(
    (state) =>
        state == OfflinePrintState.uncertain ||
        state == OfflinePrintState.pending ||
        state == OfflinePrintState.sending,
  );

  OfflinePosSale progress({
    OfflineSaleState? state,
    Map<String, dynamic>? body,
    Map<String, OfflinePrintState>? printJobs,
    Map<String, String>? printAttempts,
    String? message,
    String? serverCode,
  }) => OfflinePosSale(
    id: id,
    createdAt: createdAt,
    body: body ?? this.body,
    lines: lines,
    state: state ?? this.state,
    printJobs: printJobs ?? this.printJobs,
    printAttempts: printAttempts ?? this.printAttempts,
    tableLabel: tableLabel,
    message: message,
    serverCode: serverCode ?? this.serverCode,
  );

  /// After both sync and printing are complete, keep a receipt reference
  /// and amounts only, not customer names, notes or item details.
  OfflinePosSale compactIfFinished() {
    if (state != OfflineSaleState.synced || hasUnresolvedPrint) return this;
    return OfflinePosSale(
      id: id,
      createdAt: createdAt,
      body: {
        'idempotency_key': id,
        'expected_total_cents': totalCents,
        'sold_at': body['sold_at'],
        'payment_method': body['payment_method'],
      },
      lines: const [],
      state: state,
      printJobs: printJobs,
      serverCode: serverCode,
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'created_at': createdAt.toUtc().toIso8601String(),
    'body': body,
    'lines': lines,
    'state': state.name,
    'prints': {
      for (final entry in printJobs.entries) entry.key: entry.value.name,
    },
    'print_attempts': printAttempts,
    'table_label': tableLabel,
    'message': message,
    'server_code': serverCode,
  };

  static OfflinePosSale fromJson(Map<String, dynamic> row) => OfflinePosSale(
    id: row['id'] as String,
    createdAt: DateTime.parse(row['created_at'] as String),
    body: (row['body'] as Map).cast<String, dynamic>(),
    lines: (row['lines'] as List)
        .map((value) => (value as Map).cast<String, dynamic>())
        .toList(growable: false),
    state: OfflineSaleState.values.byName(row['state'] as String),
    printJobs: {
      for (final entry in (row['prints'] as Map).entries)
        entry.key as String: OfflinePrintState.values.byName(
          entry.value as String,
        ),
    },
    printAttempts:
        (row['print_attempts'] as Map?)?.cast<String, String>() ?? const {},
    tableLabel: row['table_label'] as String?,
    message: row['message'] as String?,
    serverCode: row['server_code'] as String?,
  );
}

class OfflinePosStore {
  OfflinePosStore(this.scope, {Future<Box<String>> Function()? open})
    : _open = open ?? _openBox;

  final String scope;
  final Future<Box<String>> Function() _open;
  static Future<Box<String>>? _opening;
  static const boxName = 'merchant_offline_pos_v1';

  static Future<Box<String>> _openBox() async {
    final opening = _opening ??= Hive.openBox<String>(boxName);
    try {
      return await opening;
    } catch (_) {
      if (identical(_opening, opening)) _opening = null;
      rethrow;
    }
  }

  String get _prefix => '$scope:sale:';
  String get _menuKey => '$scope:menu';
  String get _tablesKey => '$scope:tables';

  Future<List<OfflinePosSale>> list() async {
    final box = await _open();
    final result = [
      for (final key in box.keys.whereType<String>())
        if (key.startsWith(_prefix))
          OfflinePosSale.fromJson(
            (jsonDecode(box.get(key)!) as Map).cast<String, dynamic>(),
          ),
    ];
    result.sort((a, b) => a.createdAt.compareTo(b.createdAt));
    return result;
  }

  Future<OfflinePosSale?> get(String id) async {
    final raw = (await _open()).get('$_prefix$id');
    if (raw == null) return null;
    return OfflinePosSale.fromJson(
      (jsonDecode(raw) as Map).cast<String, dynamic>(),
    );
  }

  Future<void> put(OfflinePosSale sale) async {
    final box = await _open();
    await box.put(
      '$_prefix${sale.id}',
      jsonEncode(sale.compactIfFinished().toJson()),
    );
    await box.flush();
  }

  Future<void> deleteDraft(OfflinePosSale sale) async {
    final box = await _open();
    final key = '$_prefix${sale.id}';
    final raw = box.get(key);
    if (raw == null) return;
    final row = (jsonDecode(raw) as Map).cast<String, dynamic>();
    if (row['state'] != OfflineSaleState.awaitingCash.name) {
      throw StateError('A recorded sale cannot be discarded.');
    }
    await box.delete(key);
    await box.flush();
  }

  Future<Map<String, dynamic>?> readMenu() async {
    final raw = (await _open()).get(_menuKey);
    return raw == null
        ? null
        : (jsonDecode(raw) as Map).cast<String, dynamic>();
  }

  Future<void> writeMenu(Map<String, dynamic> data) async {
    final box = await _open();
    await box.put(_menuKey, jsonEncode(data));
    await box.flush();
  }

  Future<List<Map<String, dynamic>>?> readTables() async {
    final raw = (await _open()).get(_tablesKey);
    if (raw == null) return null;
    return (jsonDecode(raw) as List)
        .map((row) => (row as Map).cast<String, dynamic>())
        .toList(growable: false);
  }

  Future<void> writeTables(List<Map<String, dynamic>> value) async {
    final box = await _open();
    await box.put(_tablesKey, jsonEncode(value));
    await box.flush();
  }
}
