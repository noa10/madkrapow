import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Filled at bootstrap. No account, cart, or checkout state depends on it.
final appearancePreferencesProvider = Provider<SharedPreferences?>(
  (ref) => null,
);

final appearanceProvider =
    NotifierProvider<AppearanceNotifier, AppThemePreference>(
      AppearanceNotifier.new,
    );

class AppearanceNotifier extends Notifier<AppThemePreference> {
  Future<void> _pendingWrite = Future<void>.value();

  @override
  AppThemePreference build() {
    final value = ref
        .watch(appearancePreferencesProvider)
        ?.get(AppThemePreference.storageKey);
    return AppThemePreference.fromStorage(value is String ? value : null);
  }

  /// Paint immediately and serialize writes so the last selection wins.
  Future<bool> select(AppThemePreference preference) {
    state = preference;
    final preferences = ref.read(appearancePreferencesProvider);
    if (preferences == null) return Future<bool>.value(true);

    final write = _pendingWrite.then((_) async {
      try {
        return await preferences.setString(
          AppThemePreference.storageKey,
          preference.name,
        );
      } catch (_) {
        return false;
      }
    });
    _pendingWrite = write.then<void>((_) {});
    return write;
  }
}
