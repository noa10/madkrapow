import 'dart:io';
import 'dart:math';

import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../generated/tables/store_settings.dart';
import '../../../generated/tables/hubbopos_sync_runs.dart';
import '../../orders/data/merchant_api_client.dart';

/// Aggregated HubboPOS status from multiple tables.
class HubboPosStatus {
  final StoreSettingsRow settings;
  final int queuePending;
  final HubboposSyncRunsRow? recentSync;

  HubboPosStatus({
    required this.settings,
    required this.queuePending,
    this.recentSync,
  });
}

/// Branding data from store_branding.
class StoreBranding {
  const StoreBranding({
    this.logoUrl,
    this.heroImageUrl,
    required this.storeName,
  });

  final String? logoUrl;
  final String? heroImageUrl;
  final String storeName;

  factory StoreBranding.fromJson(Map<String, dynamic> json) {
    return StoreBranding(
      logoUrl: json['logo_url'] as String?,
      heroImageUrl: json['hero_image_url'] as String?,
      storeName: json['store_name'] as String? ?? 'Mad Krapow',
    );
  }
}

/// Store opening hours keyed by day (`mon`..`sun`). A null value means the
/// store is closed that day. Times are `HH:mm` in Asia/Kuala_Lumpur.
typedef StoreOperatingHours = Map<String, Map<String, String>?>;

const _operatingDayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/// The hours the storefront enforces, plus who owns them.
///
/// When GrabFood is live it owns the schedule: [hours] is Grab's, and a save is
/// staged in [pending] until Grab accepts it. Otherwise the store owns its own
/// hours and a save applies immediately.
class StoreHoursSnapshot {
  const StoreHoursSnapshot({
    required this.hours,
    required this.source,
    this.pending,
  });

  final StoreOperatingHours hours;

  /// `grabfood` or `store_settings`.
  final String source;

  /// A save Grab has not accepted yet; the store still follows [hours].
  final StoreOperatingHours? pending;

  bool get grabOwned => source == 'grabfood';
}

/// Hybrid settings repository:
/// - Reads: Supabase client directly (RLS-enforced)
/// - Actions: Via MerchantApiClient -> webapp API routes
class SettingsRepository {
  SettingsRepository(this._supabase, this._apiClient);

  final SupabaseClient _supabase;
  final MerchantApiClient _apiClient;

  /// Fetch store settings from the store_settings table.
  Future<StoreSettingsRow> fetchSettings() async {
    final response = await _supabase
        .from('store_settings')
        .select()
        .limit(1)
        .single();
    return StoreSettingsRow.fromJson(response);
  }

  // ── Store operating hours ──────────────────────────────────────────

  /// Fetch the store's opening hours through the web admin API so the
  /// response uses the same pinned row and timezone rules the storefront
  /// enforces.
  Future<StoreHoursSnapshot> fetchOperatingHours() async {
    final json = await _apiClient.get('/admin/operating-hours');
    final sync = json['sync'];
    final pending = sync is Map ? sync['pending'] : null;

    return StoreHoursSnapshot(
      hours: _parseHours(json['hours']),
      source: json['source'] is String ? json['source'] as String : 'store_settings',
      pending: pending == null ? null : _parseHours(pending),
    );
  }

  StoreOperatingHours _parseHours(Object? raw) {
    final source = raw is Map ? raw : const <String, dynamic>{};

    return {
      for (final day in _operatingDayKeys)
        day: switch (source[day]) {
          final Map value => {
            'open': value['open'] as String,
            'close': value['close'] as String,
            // Split days carry a second (dinner) window; dropping it here
            // would make the editor save a single window and close dinner.
            if (value['open2'] is String) 'open2': value['open2'] as String,
            if (value['close2'] is String) 'close2': value['close2'] as String,
          },
          _ => null,
        },
    };
  }

  /// Stage opening hours through the web admin API. With GrabFood live this
  /// only records the edit; Grab applies it on its next accepted push.
  Future<void> updateOperatingHours(StoreOperatingHours hours) async {
    await _apiClient.patch('/admin/operating-hours', {'hours': hours});
  }

  /// Fetch pending queue count from hubbopos_sync_queue.
  Future<int> fetchQueuePending() async {
    final response = await _supabase
        .from('hubbopos_sync_queue')
        .select('status')
        .eq('status', 'pending');
    return response.length;
  }

  /// Fetch the most recent sync run from hubbopos_sync_runs.
  Future<HubboposSyncRunsRow?> fetchRecentSync() async {
    final response = await _supabase
        .from('hubbopos_sync_runs')
        .select()
        .order('started_at', ascending: false)
        .limit(1);

    if (response.isEmpty) return null;
    return HubboposSyncRunsRow.fromJson(response.first);
  }

  /// Fetch all HubboPOS status data in parallel.
  Future<HubboPosStatus> fetchHubboPosStatus() async {
    final results = await Future.wait([
      fetchSettings(),
      fetchQueuePending(),
      fetchRecentSync(),
    ]);

    return HubboPosStatus(
      settings: results[0] as StoreSettingsRow,
      queuePending: results[1] as int,
      recentSync: results[2] as HubboposSyncRunsRow?,
    );
  }

  /// Test HubboPOS connection via the web API.
  Future<void> testConnection() async {
    await _apiClient.testHubboPosConnection();
  }

  /// Trigger a full HubboPOS sync via the web API.
  Future<void> syncNow() async {
    await _apiClient.syncHubboPos();
  }

  // ── Branding ───────────────────────────────────────────────────────

  static const _maxFileSize = 5 * 1024 * 1024;
  static const _allowedTypes = {'image/jpeg', 'image/png', 'image/webp'};

  /// Fetch branding fields from store_branding.
  Future<StoreBranding> fetchBranding() async {
    final response = await _supabase
        .from('store_branding')
        .select('logo_url, hero_image_url, store_name')
        .limit(1)
        .single();
    return StoreBranding.fromJson(response);
  }

  /// Validate and upload an image to Supabase Storage, then update
  /// the corresponding column in store_branding.
  /// [type] is 'logo' or 'hero'.
  Future<String> uploadImage(File file, String type) async {
    final mime = _lookupMime(file.path);
    if (!_allowedTypes.contains(mime)) {
      throw ArgumentError(
        'Invalid file type. Only JPEG, PNG, and WebP are allowed.',
      );
    }
    final length = await file.length();
    if (length > _maxFileSize) {
      throw ArgumentError('File too large. Maximum size is 5MB.');
    }

    final ext = file.path.split('.').lastOrNull ?? 'jpg';
    final fileName =
        '${DateTime.now().millisecondsSinceEpoch}-${_randomString(6)}.$ext';
    final storagePath = 'store/$type-$fileName';

    await _supabase.storage
        .from('store-images')
        .upload(storagePath, file, fileOptions: FileOptions(contentType: mime));

    final publicUrl = _supabase.storage
        .from('store-images')
        .getPublicUrl(storagePath);

    final column = type == 'logo' ? 'logo_url' : 'hero_image_url';
    final row = await _supabase.from('store_branding').select('id').single();
    final id = row['id'] as String;
    await _supabase
        .from('store_branding')
        .update({column: publicUrl})
        .eq('id', id);

    return publicUrl;
  }

  /// Remove a branding image by setting its column to null.
  Future<void> removeImage(String type) async {
    final column = type == 'logo' ? 'logo_url' : 'hero_image_url';
    final row = await _supabase.from('store_branding').select('id').single();
    final id = row['id'] as String;
    await _supabase.from('store_branding').update({column: null}).eq('id', id);
  }

  // ── Storefront notice bar ──────────────────────────────────────────

  /// Fetch the storefront notice-bar settings from store_branding.
  Future<NoticeSettings> fetchNoticeSettings() async {
    final response = await _supabase
        .from('store_branding')
        .select(NoticeSettings.columns.join(', '))
        .limit(1)
        .single();
    return NoticeSettings.fromRow(response);
  }

  /// Persist only the notice columns that differ between [current] and the
  /// [saved] snapshot, so a concurrent edit to another column survives.
  /// Returns the columns written (empty when nothing changed).
  Future<List<String>> updateNoticeSettings(
    NoticeSettings current,
    NoticeSettings saved,
  ) async {
    final patch = current.diffColumns(saved);
    if (patch.isEmpty) return const [];

    final row = await _supabase.from('store_branding').select('id').single();
    final id = row['id'] as String;
    await _supabase.from('store_branding').update(patch).eq('id', id);
    return patch.keys.toList();
  }

  /// Subscribe to realtime changes on store_branding.
  RealtimeChannel subscribeToBrandingChanges({
    required void Function() onChange,
  }) {
    return _supabase
        .channel('store-branding-changes')
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'store_branding',
          callback: (_) => onChange(),
        )
        .subscribe();
  }

  String _lookupMime(String path) {
    final ext = path.split('.').lastOrNull?.toLowerCase() ?? '';
    return switch (ext) {
      'jpg' || 'jpeg' => 'image/jpeg',
      'png' => 'image/png',
      'webp' => 'image/webp',
      _ => 'application/octet-stream',
    };
  }

  String _randomString(int length) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    final rand = Random.secure();
    final sb = StringBuffer();
    for (var i = 0; i < length; i++) {
      sb.write(chars[rand.nextInt(chars.length)]);
    }
    return sb.toString();
  }
}
