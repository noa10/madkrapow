import 'package:flutter/material.dart';

import '../app_theme_preference.dart';

/// A quick switch between the two explicit appearances.
/// The System preference belongs to the full Settings picker.
class AppAppearanceToggle extends StatelessWidget {
  const AppAppearanceToggle({super.key, required this.onChanged});

  final ValueChanged<AppThemePreference>? onChanged;

  @override
  Widget build(BuildContext context) {
    // Use the theme actually on screen so System chooses the opposite of the
    // current platform appearance, rather than treating System as Light.
    final dark = Theme.of(context).brightness == Brightness.dark;
    final next = dark ? AppThemePreference.light : AppThemePreference.dark;
    final change = onChanged;
    return IconButton(
      tooltip: dark ? 'Switch to light mode' : 'Switch to dark mode',
      icon: Icon(dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined),
      onPressed: change == null ? null : () => change(next),
    );
  }
}
