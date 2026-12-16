import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../providers/appearance_provider.dart';

/// Per-device appearance, available to every signed-in Merchant role.
class AppearanceScreen extends ConsumerStatefulWidget {
  const AppearanceScreen({super.key});

  @override
  ConsumerState<AppearanceScreen> createState() => _AppearanceScreenState();
}

class _AppearanceScreenState extends ConsumerState<AppearanceScreen> {
  bool _saving = false;

  Future<void> _select(AppThemePreference preference) async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await ref.read(merchantAppearanceProvider.notifier).select(preference);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not save your appearance.')),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final selected = ref.watch(merchantAppearanceProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Appearance settings')),
      body: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 520),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Column(
                  children: [
                    for (final preference in AppThemePreference.values)
                      ListTile(
                        leading: Icon(switch (preference) {
                          AppThemePreference.light => Icons.light_mode_outlined,
                          AppThemePreference.dark => Icons.dark_mode_outlined,
                          AppThemePreference.system =>
                            Icons.brightness_auto_outlined,
                        }),
                        title: Text(preference.label),
                        subtitle: preference == AppThemePreference.system
                            ? const Text('Follow this device’s appearance')
                            : null,
                        selected: preference == selected,
                        trailing: preference == selected
                            ? const Icon(Icons.check)
                            : null,
                        onTap: _saving ? null : () => _select(preference),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
