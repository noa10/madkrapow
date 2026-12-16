import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Loaded at boot, before the first frame. This preference is local to this app
/// installation, separate from store settings, printer settings, and POS data.
final appearancePreferencesProvider = Provider<SharedPreferences>((ref) {
  throw StateError('Appearance preferences were not loaded.');
});

final merchantAppearanceProvider =
    NotifierProvider<MerchantAppearanceNotifier, AppThemePreference>(
      MerchantAppearanceNotifier.new,
    );

class MerchantAppearanceNotifier extends Notifier<AppThemePreference> {
  Future<void> _pendingWrite = Future<void>.value();
  late AppThemePreference _lastSaved;
  int _selectionRevision = 0;

  @override
  AppThemePreference build() {
    final saved = ref
        .watch(appearancePreferencesProvider)
        .get(AppThemePreference.storageKey);
    _lastSaved = AppThemePreference.fromStorage(saved is String ? saved : null);
    ref.onDispose(() {
      _selectionRevision++;
    });
    return _lastSaved;
  }

  /// Update the screen immediately but serialize persistence. A slow earlier
  /// tap must not overwrite a later choice on restart.
  Future<void> select(AppThemePreference preference) {
    if (state == preference) return Future<void>.value();
    final preferences = ref.read(appearancePreferencesProvider);
    final revision = ++_selectionRevision;
    state = preference;

    final write = _pendingWrite.then((_) async {
      try {
        final saved = await preferences.setString(
          AppThemePreference.storageKey,
          preference.name,
        );
        if (!saved) throw StateError('Could not save the appearance setting.');
        _lastSaved = preference;
      } catch (_) {
        // A newer selection still has its own write queued. Roll back only if
        // the failed write is the latest choice.
        if (revision != _selectionRevision) return;
        state = _lastSaved;
        rethrow;
      }
    });
    _pendingWrite = write.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    return write;
  }
}
