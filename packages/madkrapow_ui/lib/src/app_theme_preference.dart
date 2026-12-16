import 'package:flutter/material.dart';

/// An explicit appearance choice. Only System follows the platform.
enum AppThemePreference {
  light(ThemeMode.light, 'Light'),
  dark(ThemeMode.dark, 'Dark'),
  system(ThemeMode.system, 'System');

  const AppThemePreference(this.themeMode, this.label);

  static const String storageKey = 'madkrapow:appearance';

  final ThemeMode themeMode;
  final String label;

  static AppThemePreference fromStorage(String? value) => switch (value) {
    'dark' => dark,
    'system' => system,
    _ => light,
  };
}
