import 'package:flutter/material.dart';

/// Fiery Wok palette.
///
/// The canonical values live in `apps/web/src/app/globals.css` (OKLCH). These
/// are the sRGB equivalents used by Flutter's 8-bit [Color].
class AppColors {
  AppColors._();

  /// Resolve a color against the active Flutter theme without changing the
  /// historical dark constants used by theme-independent code.
  static AppPalette of(BuildContext context) =>
      forBrightness(Theme.of(context).brightness);

  static AppPalette forBrightness(Brightness brightness) =>
      brightness == Brightness.dark ? _dark : _light;

  static const _dark = AppPalette._(Brightness.dark);
  static const _light = AppPalette._(Brightness.light);

  // Surfaces
  static const background = Color(0xFF0D0D0F);
  static const surface = Color(0xFF18181B);
  static const surface2 = Color(0xFF232328);
  static const surface3 = Color(0xFF37373E);
  static const surfaceSunk = Color(0xFF0A0A0C);

  // Text
  static const foreground = Color(0xFFF4F4F5);
  static const muted = Color(0xFFA1A1AA);

  // Hairlines
  static const border = Color(0x17FFFFFF); // white 9%
  static const borderStrong = Color(0x29FFFFFF); // white 16%

  // Brand action
  static const accent = Color(0xFFE11D48);
  static const accentHover = Color(0xFFC81A40);
  static const accentSoft = Color(0x29E11D48);
  static const onAccent = Color(0xFFFFFFFF);

  // Support palette
  static const ember = Color(0xFFEA580C);
  static const emberText = Color(0xFFF66018);
  static const emberSoft = Color(0x24F66018);
  static const sesame = Color(0xFFFBBF24);
  static const sesameSoft = Color(0x24FBBF24);
  static const herb = Color(0xFF10B981);
  static const herbText = Color(0xFF34D399);
  static const herbSoft = Color(0x2110B981);

  // Destructive / feedback
  static const danger = Color(0xFFEF4444);
  static const dangerText = Color(0xFFF87171);
  static const dangerSoft = Color(0x26EF4444);
  static const info = Color(0xFF38BDF8);
  static const infoSoft = Color(0x2638BDF8);
  static const warning = Color(0xFFFBBF24);
  static const warningSoft = Color(0x26FBBF24);
  static const success = Color(0xFF34D399);
  static const successSoft = Color(0x2634D399);

  // CTA gradient — the web's accessible stops, not the raw token pair.
  static const ctaGradientStart = Color(0xFFD91B41);
  static const ctaGradientEnd = Color(0xFFC2410C);

  // GrabFood brand — mirrors the web storefront's Grab pill and review stars.
  static const grabGreen = Color(0xFF00B14F);
  static const grabStar = Color(0xFFFFB800);
}

/// Brightness-specific colors, with the same roles as the legacy dark tokens.
@immutable
class AppPalette {
  const AppPalette._(this.brightness);

  final Brightness brightness;

  bool get _isDark => brightness == Brightness.dark;

  Color get background =>
      _isDark ? AppColors.background : const Color(0xFFFAF7F2);
  Color get surface => _isDark ? AppColors.surface : const Color(0xFFFFFFFF);
  Color get surface2 => _isDark ? AppColors.surface2 : const Color(0xFFF3ECE5);
  Color get surface3 => _isDark ? AppColors.surface3 : const Color(0xFFE8DCD3);
  Color get surfaceSunk =>
      _isDark ? AppColors.surfaceSunk : const Color(0xFFF5EFE8);
  Color get foreground =>
      _isDark ? AppColors.foreground : const Color(0xFF251B18);
  Color get muted => _isDark ? AppColors.muted : const Color(0xFF665650);
  Color get border => _isDark ? AppColors.border : const Color(0x26251B18);
  Color get borderStrong =>
      _isDark ? AppColors.borderStrong : const Color(0xFF967F74);
  Color get accent => _isDark ? AppColors.accent : const Color(0xFFC51F42);
  Color get accentHover =>
      _isDark ? AppColors.accentHover : const Color(0xFFA31636);
  Color get accentSoft =>
      _isDark ? AppColors.accentSoft : const Color(0x19C51F42);
  Color get onAccent => _isDark ? AppColors.onAccent : const Color(0xFFFFFFFF);
  Color get ember => _isDark ? AppColors.ember : const Color(0xFFA6410D);
  Color get emberText =>
      _isDark ? AppColors.emberText : const Color(0xFFA6410D);
  Color get emberSoft =>
      _isDark ? AppColors.emberSoft : const Color(0x19A6410D);
  Color get sesame => _isDark ? AppColors.sesame : const Color(0xFF765100);
  Color get sesameSoft =>
      _isDark ? AppColors.sesameSoft : const Color(0x26E9A628);
  Color get herb => _isDark ? AppColors.herb : const Color(0xFF096749);
  Color get herbText => _isDark ? AppColors.herbText : const Color(0xFF096749);
  Color get herbSoft => _isDark ? AppColors.herbSoft : const Color(0x1F096749);
  Color get danger => _isDark ? AppColors.danger : const Color(0xFFB42318);
  Color get dangerText =>
      _isDark ? AppColors.dangerText : const Color(0xFFB42318);
  Color get dangerSoft =>
      _isDark ? AppColors.dangerSoft : const Color(0x19B42318);
  Color get info => _isDark ? AppColors.info : const Color(0xFF0D6085);
  Color get infoSoft => _isDark ? AppColors.infoSoft : const Color(0x190D6085);
  Color get warning => _isDark ? AppColors.warning : const Color(0xFF765100);
  Color get warningSoft =>
      _isDark ? AppColors.warningSoft : const Color(0x26E9A628);
  Color get success => _isDark ? AppColors.success : const Color(0xFF096749);
  Color get successSoft =>
      _isDark ? AppColors.successSoft : const Color(0x1F096749);
  Color get ctaGradientStart =>
      _isDark ? AppColors.ctaGradientStart : const Color(0xFFC51F42);
  Color get ctaGradientEnd =>
      _isDark ? AppColors.ctaGradientEnd : const Color(0xFFA6410D);
  Color get grabGreen =>
      _isDark ? AppColors.grabGreen : const Color(0xFF00773D);
  Color get grabStar => _isDark ? AppColors.grabStar : const Color(0xFF805600);
}

/// A semantic status colour set for order/status chips.
@immutable
class AppStatusTone {
  const AppStatusTone({
    required this.foreground,
    required this.background,
    required this.border,
  });

  final Color foreground;
  final Color background;
  final Color border;
}

/// Central status palette shared by the customer and merchant apps.
///
/// These intentionally keep distinct semantic hues (pending amber, paid sky,
/// accepted violet, preparing ember, ready herb, picked-up indigo, delivered
/// teal, cancelled danger). Crimson remains reserved for primary actions.
class AppStatusColors {
  AppStatusColors._();

  static const _neutral = AppStatusTone(
    foreground: AppColors.muted,
    background: Color(0x26A1A1AA),
    border: Color(0x66A1A1AA),
  );

  static const Map<String, AppStatusTone> _tones = {
    'pending': AppStatusTone(
      foreground: AppColors.sesame,
      background: AppColors.sesameSoft,
      border: Color(0x66FBBF24),
    ),
    'paid': AppStatusTone(
      foreground: AppColors.info,
      background: AppColors.infoSoft,
      border: Color(0x6638BDF8),
    ),
    'accepted': AppStatusTone(
      foreground: Color(0xFFA78BFA),
      background: Color(0x26A78BFA),
      border: Color(0x66A78BFA),
    ),
    'preparing': AppStatusTone(
      foreground: Color(0xFFFB923C),
      background: Color(0x26F97316),
      border: Color(0x66F97316),
    ),
    'ready': AppStatusTone(
      foreground: AppColors.herbText,
      background: AppColors.successSoft,
      border: Color(0x6634D399),
    ),
    'picked_up': AppStatusTone(
      foreground: Color(0xFF818CF8),
      background: Color(0x26818CF8),
      border: Color(0x66818CF8),
    ),
    'delivering': AppStatusTone(
      foreground: Color(0xFF818CF8),
      background: Color(0x26818CF8),
      border: Color(0x66818CF8),
    ),
    'delivered': AppStatusTone(
      foreground: Color(0xFF2DD4BF),
      background: Color(0x262DD4BF),
      border: Color(0x662DD4BF),
    ),
    'completed': AppStatusTone(
      foreground: Color(0xFF2DD4BF),
      background: Color(0x262DD4BF),
      border: Color(0x662DD4BF),
    ),
    'cancelled': AppStatusTone(
      foreground: AppColors.dangerText,
      background: AppColors.dangerSoft,
      border: Color(0x66EF4444),
    ),
    'canceled': AppStatusTone(
      foreground: AppColors.dangerText,
      background: AppColors.dangerSoft,
      border: Color(0x66EF4444),
    ),
    'active': AppStatusTone(
      foreground: AppColors.herbText,
      background: AppColors.successSoft,
      border: Color(0x6634D399),
    ),
    'inactive': _neutral,
    'scheduled': AppStatusTone(
      foreground: AppColors.info,
      background: AppColors.infoSoft,
      border: Color(0x6638BDF8),
    ),
    'depleted': AppStatusTone(
      foreground: AppColors.sesame,
      background: AppColors.sesameSoft,
      border: Color(0x66FBBF24),
    ),
    'expired': AppStatusTone(
      foreground: AppColors.dangerText,
      background: AppColors.dangerSoft,
      border: Color(0x66EF4444),
    ),
  };

  static const _lightNeutral = AppStatusTone(
    foreground: Color(0xFF665650),
    background: Color(0xFFF3ECE5),
    border: Color(0xFF967F74),
  );

  static const Map<String, AppStatusTone> _lightTones = {
    'inactive': _lightNeutral,
    'pending': AppStatusTone(
      foreground: Color(0xFF765100),
      background: Color(0xFFFFF2D7),
      border: Color(0xFFA88137),
    ),
    'paid': AppStatusTone(
      foreground: Color(0xFF0D6085),
      background: Color(0xFFE8F3F8),
      border: Color(0xFF6193A9),
    ),
    'accepted': AppStatusTone(
      foreground: Color(0xFF6741A4),
      background: Color(0xFFF0E9FA),
      border: Color(0xFF9B84BB),
    ),
    'preparing': AppStatusTone(
      foreground: Color(0xFFA6410D),
      background: Color(0xFFFDEEE1),
      border: Color(0xFFBD8A63),
    ),
    'ready': AppStatusTone(
      foreground: Color(0xFF096749),
      background: Color(0xFFE7F3EB),
      border: Color(0xFF679D87),
    ),
    'picked_up': AppStatusTone(
      foreground: Color(0xFF45489B),
      background: Color(0xFFEEEEFA),
      border: Color(0xFF8789B5),
    ),
    'delivering': AppStatusTone(
      foreground: Color(0xFF45489B),
      background: Color(0xFFEEEEFA),
      border: Color(0xFF8789B5),
    ),
    'delivered': AppStatusTone(
      foreground: Color(0xFF09675D),
      background: Color(0xFFE3F2EE),
      border: Color(0xFF65998D),
    ),
    'completed': AppStatusTone(
      foreground: Color(0xFF09675D),
      background: Color(0xFFE3F2EE),
      border: Color(0xFF65998D),
    ),
    'cancelled': AppStatusTone(
      foreground: Color(0xFFB42318),
      background: Color(0xFFFAEAE7),
      border: Color(0xFFBF796D),
    ),
    'canceled': AppStatusTone(
      foreground: Color(0xFFB42318),
      background: Color(0xFFFAEAE7),
      border: Color(0xFFBF796D),
    ),
    'active': AppStatusTone(
      foreground: Color(0xFF096749),
      background: Color(0xFFE7F3EB),
      border: Color(0xFF679D87),
    ),
    'scheduled': AppStatusTone(
      foreground: Color(0xFF0D6085),
      background: Color(0xFFE8F3F8),
      border: Color(0xFF6193A9),
    ),
    'depleted': AppStatusTone(
      foreground: Color(0xFF765100),
      background: Color(0xFFFFF2D7),
      border: Color(0xFFA88137),
    ),
    'expired': AppStatusTone(
      foreground: Color(0xFFB42318),
      background: Color(0xFFFAEAE7),
      border: Color(0xFFBF796D),
    ),
  };

  static const Map<String, String> _labels = {
    'pending': 'Pending',
    'paid': 'Paid',
    'accepted': 'Accepted',
    'preparing': 'Preparing',
    'ready': 'Ready',
    'picked_up': 'Picked up',
    'delivering': 'Delivering',
    'delivered': 'Delivered',
    'completed': 'Completed',
    'cancelled': 'Cancelled',
    'canceled': 'Canceled',
    'active': 'Active',
    'inactive': 'Inactive',
    'scheduled': 'Scheduled',
    'depleted': 'Depleted',
    'expired': 'Expired',
  };

  static AppStatusTone of(
    String status, {
    Brightness brightness = Brightness.dark,
  }) {
    final key = status.trim().toLowerCase();
    return brightness == Brightness.light
        ? _lightTones[key] ?? _lightNeutral
        : _tones[key] ?? _neutral;
  }

  static String labelOf(String status, {String? fallback}) {
    return _labels[status.trim().toLowerCase()] ?? fallback ?? status;
  }
}
