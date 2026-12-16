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
  @override
  AppThemePreference build() {
    final saved = ref
        .watch(appearancePreferencesProvider)
        .get(AppThemePreference.storageKey);
    return AppThemePreference.fromStorage(saved is String ? saved : null);
  }

  Future<void> select(AppThemePreference preference) async {
    if (state == preference) return;
    final saved = await ref
        .read(appearancePreferencesProvider)
        .setString(AppThemePreference.storageKey, preference.name);
    if (!saved) throw StateError('Could not save the appearance setting.');
    state = preference;
  }
}
