import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../core/providers/appearance_provider.dart';
import '../../../../core/services/update/app_updates_panel.dart';

class AppSettingsScreen extends ConsumerWidget {
  const AppSettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final appearance = ref.watch(appearanceProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text('Appearance', style: theme.textTheme.titleLarge),
          const SizedBox(height: 4),
          Text(
            'Choose how Mad Krapow looks on this device.',
            style: theme.textTheme.bodyMedium?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: RadioGroup<AppThemePreference>(
              groupValue: appearance,
              onChanged: (value) async {
                if (value == null || value == appearance) return;
                final saved = await ref
                    .read(appearanceProvider.notifier)
                    .select(value);
                if (!saved &&
                    context.mounted &&
                    ref.read(appearanceProvider) == value) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text(
                        'Appearance changed, but could not be saved.',
                      ),
                    ),
                  );
                }
              },
              child: const Column(
                children: [
                  RadioListTile<AppThemePreference>(
                    value: AppThemePreference.light,
                    title: Text('Light'),
                    secondary: Icon(Icons.light_mode_outlined),
                  ),
                  RadioListTile<AppThemePreference>(
                    value: AppThemePreference.dark,
                    title: Text('Dark'),
                    secondary: Icon(Icons.dark_mode_outlined),
                  ),
                  RadioListTile<AppThemePreference>(
                    value: AppThemePreference.system,
                    title: Text('System'),
                    subtitle: Text('Follow your device setting'),
                    secondary: Icon(Icons.brightness_auto_outlined),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 20),
          const AppUpdatesPanel(),
        ],
      ),
    );
  }
}
