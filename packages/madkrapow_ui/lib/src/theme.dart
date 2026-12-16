import 'package:flutter/material.dart';

import 'tokens/app_colors.dart';
import 'tokens/app_radii.dart';
import 'tokens/app_theme_extension.dart';
import 'tokens/app_typography.dart';

/// The two Fiery Wok themes shared by the Flutter apps.
class AppTheme {
  AppTheme._();

  static final ThemeData darkTheme = _build(Brightness.dark);
  static final ThemeData lightTheme = _build(Brightness.light);

  static ThemeData _build(Brightness brightness) {
    final dark = brightness == Brightness.dark;
    final palette = AppColors.forBrightness(brightness);
    final typography = dark
        ? AppTypography.textTheme
        : AppTypography.textTheme.apply(
            bodyColor: palette.foreground,
            displayColor: palette.foreground,
          );

    const darkScheme = ColorScheme.dark(
      primary: AppColors.accent,
      onPrimary: AppColors.onAccent,
      primaryContainer: AppColors.accentSoft,
      onPrimaryContainer: AppColors.foreground,
      secondary: AppColors.ember,
      onSecondary: AppColors.onAccent,
      secondaryContainer: AppColors.emberSoft,
      onSecondaryContainer: AppColors.foreground,
      tertiary: AppColors.herb,
      onTertiary: AppColors.background,
      tertiaryContainer: AppColors.herbSoft,
      onTertiaryContainer: AppColors.herbText,
      error: AppColors.danger,
      onError: AppColors.onAccent,
      errorContainer: AppColors.dangerSoft,
      onErrorContainer: AppColors.dangerText,
      surface: AppColors.surface,
      onSurface: AppColors.foreground,
      onSurfaceVariant: AppColors.muted,
      surfaceContainerLowest: AppColors.surfaceSunk,
      surfaceContainerLow: AppColors.surface,
      surfaceContainer: AppColors.surface2,
      surfaceContainerHigh: AppColors.surface3,
      surfaceContainerHighest: AppColors.surface3,
      outline: AppColors.borderStrong,
      outlineVariant: AppColors.border,
      shadow: Color(0xFF000000),
      scrim: Color(0xCC000000),
      inverseSurface: AppColors.foreground,
      onInverseSurface: AppColors.background,
      inversePrimary: AppColors.accentHover,
      surfaceTint: Colors.transparent,
    );

    final scheme = dark
        ? darkScheme
        : ColorScheme.light(
            primary: palette.accent,
            onPrimary: palette.onAccent,
            primaryContainer: palette.accentSoft,
            onPrimaryContainer: palette.accentHover,
            secondary: palette.ember,
            onSecondary: palette.onAccent,
            secondaryContainer: palette.emberSoft,
            onSecondaryContainer: palette.emberText,
            tertiary: palette.herb,
            onTertiary: palette.onAccent,
            tertiaryContainer: palette.herbSoft,
            onTertiaryContainer: palette.herbText,
            error: palette.danger,
            onError: palette.onAccent,
            errorContainer: palette.dangerSoft,
            onErrorContainer: palette.dangerText,
            surface: palette.surface,
            onSurface: palette.foreground,
            onSurfaceVariant: palette.muted,
            surfaceContainerLowest: palette.background,
            surfaceContainerLow: palette.surfaceSunk,
            surfaceContainer: palette.surface2,
            surfaceContainerHigh: palette.surface3,
            surfaceContainerHighest: palette.surface3,
            outline: palette.borderStrong,
            outlineVariant: palette.border,
            shadow: Colors.black,
            scrim: const Color(0xCC000000),
            inverseSurface: palette.foreground,
            onInverseSurface: palette.background,
            inversePrimary: const Color(0xFFFFA9B7),
            surfaceTint: Colors.transparent,
          );

    final base = ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: scheme,
      scaffoldBackgroundColor: palette.background,
      canvasColor: palette.background,
      cardColor: palette.surface,
      dividerColor: palette.border,
      fontFamily: AppTypography.fontFamily,
      textTheme: typography,
      visualDensity: VisualDensity.standard,
      splashFactory: InkRipple.splashFactory,
      extensions: <ThemeExtension<dynamic>>[
        dark ? BrandColors.fallback : BrandColors.fromPalette(palette),
      ],
    );

    return base.copyWith(
      appBarTheme: AppBarTheme(
        backgroundColor: palette.background,
        foregroundColor: palette.foreground,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: typography.titleLarge,
        iconTheme: IconThemeData(color: palette.foreground),
        actionsIconTheme: IconThemeData(color: palette.foreground),
      ),
      cardTheme: CardThemeData(
        color: palette.surface,
        surfaceTintColor: Colors.transparent,
        shadowColor: Colors.transparent,
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: AppRadii.lgRadius),
        clipBehavior: Clip.antiAlias,
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: palette.accent,
          foregroundColor: palette.onAccent,
          disabledBackgroundColor: palette.surface3,
          disabledForegroundColor: palette.muted,
          minimumSize: const Size(0, 48),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: AppRadii.pillBorder,
          textStyle: typography.labelLarge,
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: palette.accent,
          foregroundColor: palette.onAccent,
          disabledBackgroundColor: palette.surface3,
          disabledForegroundColor: palette.muted,
          elevation: 0,
          shadowColor: Colors.transparent,
          surfaceTintColor: Colors.transparent,
          minimumSize: const Size(0, 48),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: AppRadii.pillBorder,
          textStyle: typography.labelLarge,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: palette.foreground,
          disabledForegroundColor: palette.muted,
          side: BorderSide(color: palette.borderStrong),
          minimumSize: const Size(0, 48),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: AppRadii.pillBorder,
          textStyle: typography.labelLarge,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: palette.accent,
          textStyle: typography.labelLarge,
          shape: AppRadii.pillBorder,
        ),
      ),
      iconTheme: IconThemeData(color: palette.foreground),
      dividerTheme: DividerThemeData(
        color: palette.border,
        thickness: 1,
        space: 1,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: palette.surface,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 16,
          vertical: 14,
        ),
        hintStyle: typography.bodyMedium?.copyWith(color: palette.muted),
        labelStyle: typography.bodyMedium?.copyWith(color: palette.muted),
        floatingLabelStyle: typography.bodySmall?.copyWith(
          color: palette.accent,
        ),
        prefixIconColor: palette.muted,
        suffixIconColor: palette.muted,
        errorStyle: typography.bodySmall?.copyWith(color: palette.dangerText),
        border: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.border),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.border),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.accent, width: 1.5),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.danger),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.danger, width: 1.5),
        ),
        disabledBorder: OutlineInputBorder(
          borderRadius: AppRadii.mdRadius,
          borderSide: BorderSide(color: palette.border),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        height: 64,
        backgroundColor: palette.surfaceSunk,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        indicatorColor: palette.accentSoft,
        indicatorShape: AppRadii.pillBorder,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        iconTheme: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return IconThemeData(color: palette.accent);
          }
          return IconThemeData(color: palette.muted);
        }),
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return typography.labelSmall?.copyWith(
            fontSize: 11,
            letterSpacing: 0.1,
            fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
            color: selected ? palette.accent : palette.muted,
          );
        }),
      ),
      bottomNavigationBarTheme: BottomNavigationBarThemeData(
        backgroundColor: palette.surfaceSunk,
        elevation: 0,
        type: BottomNavigationBarType.fixed,
        selectedItemColor: palette.accent,
        unselectedItemColor: palette.muted,
        selectedLabelStyle: TextStyle(
          fontFamily: AppTypography.fontFamily,
          fontSize: 11,
          fontWeight: FontWeight.w700,
        ),
        unselectedLabelStyle: TextStyle(
          fontFamily: AppTypography.fontFamily,
          fontSize: 11,
          fontWeight: FontWeight.w600,
        ),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: palette.surface,
        modalBackgroundColor: palette.surface,
        surfaceTintColor: Colors.transparent,
        modalBarrierColor: Color(0xB3000000),
        elevation: 0,
        modalElevation: 0,
        showDragHandle: false,
        dragHandleColor: palette.borderStrong,
        dragHandleSize: Size(44, 4),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(AppRadii.xl),
          ),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: palette.surface,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        barrierColor: const Color(0xB3000000),
        shape: RoundedRectangleBorder(borderRadius: AppRadii.xlRadius),
        titleTextStyle: typography.titleLarge,
        contentTextStyle: typography.bodyMedium?.copyWith(color: palette.muted),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: palette.surface2,
        contentTextStyle: typography.bodyMedium?.copyWith(
          color: palette.foreground,
        ),
        actionTextColor: palette.accent,
        behavior: SnackBarBehavior.floating,
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: AppRadii.mdRadius),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: palette.surface2,
        selectedColor: palette.accentSoft,
        disabledColor: palette.surface2,
        labelStyle: typography.labelMedium?.copyWith(color: palette.foreground),
        secondaryLabelStyle: typography.labelMedium?.copyWith(
          color: palette.accent,
        ),
        side: BorderSide(color: palette.border),
        shape: const StadiumBorder(),
        showCheckmark: false,
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      ),
      tabBarTheme: TabBarThemeData(
        labelColor: palette.foreground,
        unselectedLabelColor: palette.muted,
        indicatorColor: palette.accent,
        indicatorSize: TabBarIndicatorSize.tab,
        dividerColor: palette.border,
        labelStyle: typography.labelLarge,
        unselectedLabelStyle: typography.labelMedium,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return palette.onAccent;
          }
          return palette.muted;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return palette.accent;
          }
          return palette.surface3;
        }),
        trackOutlineColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return Colors.transparent;
          }
          return palette.borderStrong;
        }),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: palette.accent,
        linearTrackColor: palette.surface3,
        circularTrackColor: palette.surface3,
      ),
      listTileTheme: ListTileThemeData(
        iconColor: palette.muted,
        textColor: palette.foreground,
        titleTextStyle: typography.titleMedium,
        subtitleTextStyle: typography.bodySmall?.copyWith(color: palette.muted),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16),
        minVerticalPadding: 8,
        shape: RoundedRectangleBorder(borderRadius: AppRadii.mdRadius),
      ),
      tooltipTheme: TooltipThemeData(
        decoration: BoxDecoration(
          color: palette.surface2,
          borderRadius: AppRadii.smRadius,
          border: Border.all(color: palette.border),
        ),
        textStyle: typography.bodySmall?.copyWith(color: palette.foreground),
        waitDuration: const Duration(milliseconds: 400),
      ),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: palette.accent,
        selectionColor: palette.accentSoft,
        selectionHandleColor: palette.accent,
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: palette.accent,
        foregroundColor: palette.onAccent,
        elevation: 0,
        focusElevation: 0,
        hoverElevation: 0,
        highlightElevation: 0,
        shape: RoundedRectangleBorder(borderRadius: AppRadii.lgRadius),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: palette.surface2,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        textStyle: typography.bodyMedium,
        shape: RoundedRectangleBorder(borderRadius: AppRadii.mdRadius),
      ),
    );
  }
}
