import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:madkrapow_mobile/app.dart';
import 'package:madkrapow_mobile/config/routes.dart';
import 'package:madkrapow_mobile/core/providers/appearance_provider.dart';
import 'package:madkrapow_mobile/core/providers/supabase_provider.dart';
import 'package:madkrapow_mobile/core/services/update/github_updater.dart';
import 'package:madkrapow_mobile/core/services/update/update_providers.dart';
import 'package:madkrapow_mobile/core/services/update/update_settings_service.dart';
import 'package:madkrapow_mobile/features/auth/presentation/widgets/auth_listener.dart';
import 'package:madkrapow_mobile/features/cart/data/cart_item.dart';
import 'package:madkrapow_mobile/features/cart/presentation/screens/cart_screen.dart';
import 'package:madkrapow_mobile/features/cart/providers/cart_provider.dart';
import 'package:madkrapow_mobile/features/checkout/providers/checkout_providers.dart';
import 'package:madkrapow_mobile/features/menu/data/grab_reviews_repository.dart';
import 'package:madkrapow_mobile/features/menu/presentation/screens/home_screen.dart';
import 'package:madkrapow_mobile/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_mobile/features/menu/providers/promo_preview_provider.dart';
import 'package:madkrapow_mobile/features/profile/data/profile_repository.dart';
import 'package:madkrapow_mobile/features/profile/data/store_settings_repository.dart';
import 'package:madkrapow_mobile/features/profile/presentation/screens/app_settings_screen.dart';
import 'package:madkrapow_mobile/features/profile/presentation/screens/profile_screen.dart';
import 'package:madkrapow_mobile/generated/tables/customers.dart';
import 'package:madkrapow_mobile/generated/tables/store_settings.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:mocktail/mocktail.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

void main() {
  final output = Platform.environment['MK_CUSTOMER_PREVIEW_DIR'];
  setUpAll(() async {
    // Headless Flutter otherwise uses the Ahem test font.
    final font = FontLoader('PlusJakartaSans')
      ..addFont(
        rootBundle.load(
          'packages/madkrapow_ui/assets/fonts/PlusJakartaSans-Variable.ttf',
        ),
      );
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await Future.wait([font.load(), icons.load()]);
  });

  testWidgets('Light is the first-frame default, even on a dark OS', (
    tester,
  ) async {
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    final fixture = await _mount(tester);
    expect(_brightness(tester, CartScreen), Brightness.light);
    expect(
      fixture.container.read(appearanceProvider),
      AppThemePreference.light,
    );
    await fixture.finish(tester);
  });

  testWidgets('a saved Dark is painted on the first frame', (tester) async {
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    final fixture = await _mount(tester, storedMode: 'dark');
    expect(_brightness(tester, CartScreen), Brightness.dark);
    await fixture.finish(tester);
  });

  testWidgets(
    'navigating and switching Appearance preserves the customer state',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      final fixture = await _mount(tester);
      final cart = fixture.container.read(cartProvider);
      final auth = tester.state(find.byType(AuthListener));
      fixture.container
          .read(checkoutProvider.notifier)
          .toggleManualContact(true);
      final checkout = fixture.container.read(checkoutProvider);
      await _capture(tester, fixture, output, 'customer-cart-light');

      unawaited(fixture.router.push<void>(AppRoutes.appSettings));
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsOneWidget);
      expect(_brightness(tester, AppSettingsScreen), Brightness.light);
      final pushedSettings =
          fixture.router.routerDelegate.currentConfiguration.last;
      expect(pushedSettings.matchedLocation, AppRoutes.appSettings);
      await _capture(tester, fixture, output, 'customer-settings-light');

      await tester.tap(find.text('Dark'));
      await tester.pumpAndSettle();
      expect(_brightness(tester, AppSettingsScreen), Brightness.dark);
      expect(
        fixture.preferences.getString(AppThemePreference.storageKey),
        'dark',
      );
      expect(
        fixture.router.routerDelegate.currentConfiguration.last,
        same(pushedSettings),
      );
      expect(fixture.router.canPop(), isTrue);
      expect(tester.state(find.byType(AuthListener)), same(auth));
      expect(fixture.container.read(cartProvider), same(cart));
      expect(fixture.container.read(checkoutProvider), same(checkout));
      await _capture(tester, fixture, output, 'customer-settings-dark');

      fixture.router.pop();
      await tester.pumpAndSettle();
      expect(_brightness(tester, CartScreen), Brightness.dark);
      expect(find.text('Pad Krapow Chicken'), findsOneWidget);
      await _capture(tester, fixture, output, 'customer-cart-dark');

      fixture.router.go(AppRoutes.checkout);
      await tester.pumpAndSettle();
      final checkoutRoute = tester.state(find.byType(_CheckoutRouteProbe));
      await tester.enterText(
        find.byType(TextField),
        'Synthetic checkout draft',
      );
      await fixture.container
          .read(appearanceProvider.notifier)
          .select(AppThemePreference.light);
      await tester.pumpAndSettle();
      expect(
        tester.state(find.byType(_CheckoutRouteProbe)),
        same(checkoutRoute),
      );
      expect(find.text('Synthetic checkout draft'), findsOneWidget);
      expect(
        fixture.router.routeInformationProvider.value.uri.path,
        AppRoutes.checkout,
      );
      expect(fixture.container.read(routerProvider), same(fixture.router));
      expect(fixture.container.read(cartProvider), same(cart));
      expect(fixture.container.read(checkoutProvider), same(checkout));
      expect(tester.takeException(), isNull);
      await fixture.finish(tester);
    },
  );

  testWidgets(
    'System is saved as System and reacts to the OS without navigation',
    (tester) async {
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      final fixture = await _mount(tester);
      unawaited(fixture.router.push<void>(AppRoutes.appSettings));
      await tester.pumpAndSettle();
      await tester.tap(find.text('System'));
      await tester.pumpAndSettle();
      expect(_brightness(tester, AppSettingsScreen), Brightness.light);
      expect(
        fixture.preferences.getString(AppThemePreference.storageKey),
        'system',
      );

      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pumpAndSettle();
      expect(_brightness(tester, AppSettingsScreen), Brightness.dark);
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      await tester.pumpAndSettle();
      expect(_brightness(tester, AppSettingsScreen), Brightness.light);
      expect(
        fixture.router.routerDelegate.currentConfiguration.last.matchedLocation,
        AppRoutes.appSettings,
      );
      expect(
        fixture.container.read(appearanceProvider),
        AppThemePreference.system,
      );
      await fixture.finish(tester);
    },
  );

  testWidgets(
    'Home quick toggle converts either System brightness to an explicit mode',
    (tester) async {
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      final fixture = await _mount(
        tester,
        storedMode: 'system',
        useAppRouter: true,
        overrides: [
          supabaseProvider.overrideWith(
            (_) => throw StateError('Offline test'),
          ),
          currentUserProvider.overrideWithValue(_syntheticUser),
          profileProvider.overrideWith(
            (_) async => CustomerProfile(
              customer: CustomersRow.fromJson({
                'id': 'fixture-customer',
                'auth_user_id': _syntheticUser.id,
                'name': 'Fixture Customer',
              }),
            ),
          ),
          categoriesWithItemsProvider.overrideWith((_) async => []),
          grabReviewSummaryProvider.overrideWith((_) async => null),
          storeOpenProvider.overrideWithValue(true),
          storeSettingsProvider.overrideWith(
            (_) async => StoreSettingsRow.fromJson({
              'delivery_enabled': true,
              'pickup_enabled': true,
            }),
          ),
          storeBrandingProvider.overrideWith(
            (_) => const StoreBranding(storeName: 'Mad Krapow'),
          ),
          menuRealtimeWatcherProvider.overrideWith((_) {}),
          menuPeriodicRefreshProvider.overrideWith((_) => null),
          promoRealtimeWatcherProvider.overrideWith((_) {}),
          brandingRealtimeWatcherProvider.overrideWith((_) {}),
        ],
      );
      fixture.router.go(AppRoutes.home);
      await tester.pumpAndSettle();
      final home = tester.state(find.byType(HomeScreen));
      final originalRoute =
          fixture.router.routerDelegate.currentConfiguration.last;
      final cart = fixture.container.read(cartProvider);
      fixture.container
          .read(checkoutProvider.notifier)
          .toggleManualContact(true);
      final checkout = fixture.container.read(checkoutProvider);

      _expectQuickAction(tester, AppThemePreference.dark);
      expect(find.byType(RadioGroup<AppThemePreference>), findsNothing);
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pump();
      final goLight = _expectQuickAction(tester, AppThemePreference.light);
      _expectStoredAppearance(fixture, AppThemePreference.system);
      await tester.tap(goLight);
      await tester.pump();
      expect(_brightness(tester, HomeScreen), Brightness.light);
      _expectStoredAppearance(fixture, AppThemePreference.light);
      _expectQuickAction(tester, AppThemePreference.dark);
      expect(
        fixture.router.routerDelegate.currentConfiguration.last,
        same(originalRoute),
      );
      expect(tester.state(find.byType(HomeScreen)), same(home));
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      await tester.pump();
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pump();
      expect(_brightness(tester, HomeScreen), Brightness.light);

      // The normal More > Settings entry still offers all three modes.
      await tester.tap(_navTab('More'));
      await tester.pumpAndSettle();
      final settings = find.widgetWithText(ListTile, 'Settings');
      await tester.scrollUntilVisible(
        settings,
        150,
        scrollable: find.descendant(
          of: find.byType(ProfileScreen),
          matching: find.byType(Scrollable),
        ),
      );
      await tester.tap(settings);
      await tester.pumpAndSettle();
      expect(find.byType(AppSettingsScreen), findsOneWidget);
      expect(find.byType(AppAppearanceToggle), findsNothing);
      expect(find.byType(RadioListTile<AppThemePreference>), findsNWidgets(3));
      await tester.tap(find.text('System'));
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      await tester.pumpAndSettle();
      expect(_brightness(tester, AppSettingsScreen), Brightness.light);
      _expectStoredAppearance(fixture, AppThemePreference.system);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(_navTab('Home'));
      await tester.pumpAndSettle();
      expect(tester.state(find.byType(HomeScreen)), same(home));

      final goDark = _expectQuickAction(tester, AppThemePreference.dark);
      final currentRoute =
          fixture.router.routerDelegate.currentConfiguration.last;
      await tester.tap(goDark);
      await tester.pump();
      expect(_brightness(tester, HomeScreen), Brightness.dark);
      _expectStoredAppearance(fixture, AppThemePreference.dark);
      _expectQuickAction(tester, AppThemePreference.light);
      expect(
        fixture.router.routerDelegate.currentConfiguration.last,
        same(currentRoute),
      );
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await tester.pump();
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      await tester.pump();
      expect(_brightness(tester, HomeScreen), Brightness.dark);

      await tester.tap(_navTab('Cart'));
      await tester.pumpAndSettle();
      expect(find.text('Pad Krapow Chicken'), findsOneWidget);
      expect(fixture.container.read(routerProvider), same(fixture.router));
      expect(fixture.container.read(cartProvider), same(cart));
      expect(fixture.container.read(checkoutProvider), same(checkout));
      expect(tester.takeException(), isNull);
      await fixture.finish(tester);
    },
  );

  test(
    'unknown values default to Light and rapid picks persist the last choice',
    () async {
      SharedPreferences.setMockInitialValues({
        AppThemePreference.storageKey: 17,
      });
      final preferences = await SharedPreferences.getInstance();
      final container = ProviderContainer(
        overrides: [
          appearancePreferencesProvider.overrideWithValue(preferences),
        ],
      );
      addTearDown(container.dispose);
      expect(container.read(appearanceProvider), AppThemePreference.light);
      final appearance = container.read(appearanceProvider.notifier);
      final dark = appearance.select(AppThemePreference.dark);
      final system = appearance.select(AppThemePreference.system);
      expect(container.read(appearanceProvider), AppThemePreference.system);
      expect(await Future.wait([dark, system]), [true, true]);
      expect(preferences.getString(AppThemePreference.storageKey), 'system');
    },
  );
}

Brightness _brightness(WidgetTester tester, Type screen) =>
    Theme.of(tester.element(find.byType(screen))).brightness;

Finder _navTab(String label) =>
    find.descendant(of: find.byType(NavigationBar), matching: find.text(label));

Finder _expectQuickAction(WidgetTester tester, AppThemePreference target) {
  final tooltip = 'Switch to ${target.name} mode';
  final icon = target == AppThemePreference.dark
      ? Icons.dark_mode_outlined
      : Icons.light_mode_outlined;
  final quick = find.byType(AppAppearanceToggle);
  expect(quick, findsOneWidget);
  expect(
    find.descendant(of: quick, matching: find.byType(IconButton)),
    findsOneWidget,
  );
  expect(
    find.descendant(of: quick, matching: find.byIcon(icon)),
    findsOneWidget,
  );
  final button = find.byTooltip(tooltip);
  expect(button, findsOneWidget);
  final data = tester.getSemantics(button).getSemanticsData();
  expect(data.tooltip, tooltip);
  expect(data.flagsCollection.isButton, isTrue);
  expect(data.hasAction(ui.SemanticsAction.tap), isTrue);
  return button;
}

void _expectStoredAppearance(
  _AppearanceFixture fixture,
  AppThemePreference preference,
) {
  expect(fixture.container.read(appearanceProvider), preference);
  expect(
    fixture.preferences.getString(AppThemePreference.storageKey),
    preference.name,
  );
}

const _syntheticUser = User(
  id: 'fixture-user',
  appMetadata: {},
  userMetadata: {},
  aud: 'authenticated',
  createdAt: '2026-01-01T00:00:00Z',
);

Future<void> _capture(
  WidgetTester tester,
  _AppearanceFixture fixture,
  String? output,
  String file,
) async {
  if (output == null) return;
  await tester.runAsync(() async {
    final boundary =
        fixture.captureKey.currentContext!.findRenderObject()!
            as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    try {
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await File('$output/$file.png').writeAsBytes(bytes!.buffer.asUint8List());
    } finally {
      image.dispose();
    }
  });
}

Future<_AppearanceFixture> _mount(
  WidgetTester tester, {
  String? storedMode,
  bool useAppRouter = false,
  List<Override> overrides = const [],
}) async {
  SharedPreferences.setMockInitialValues({
    AppThemePreference.storageKey: ?storedMode,
  });
  final preferences = await SharedPreferences.getInstance();
  final updater = _SyntheticUpdater();
  when(updater.initDownloader).thenAnswer((_) async {});
  when(updater.cleanupOldApks).thenAnswer((_) async {});
  when(() => updater.check(force: any(named: 'force'))).thenAnswer(
    (_) async => const UpdateCheckResult(status: UpdateCheckStatus.upToDate),
  );

  final router = useAppRouter
      ? null
      : GoRouter(
          initialLocation: AppRoutes.cart,
          routes: [
            GoRoute(
              path: AppRoutes.cart,
              builder: (_, _) => const CartScreen(),
            ),
            GoRoute(
              path: AppRoutes.appSettings,
              builder: (_, _) => const AppSettingsScreen(),
            ),
            GoRoute(
              path: AppRoutes.checkout,
              builder: (_, _) => const _CheckoutRouteProbe(),
            ),
          ],
        );
  final container = ProviderContainer(
    overrides: [
      appearancePreferencesProvider.overrideWithValue(preferences),
      authStateProvider.overrideWith((_) => const Stream<AuthState>.empty()),
      if (router != null) routerProvider.overrideWithValue(router),
      cartProvider.overrideWith(_SyntheticCart.new),
      updateSettingsProvider.overrideWithValue(
        UpdateSettingsService(preferences),
      ),
      packageInfoProvider.overrideWithValue(
        PackageInfo(
          appName: 'Mad Krapow',
          packageName: 'preview.invalid',
          version: '0.1.1',
          buildNumber: '1001',
        ),
      ),
      githubUpdaterProvider.overrideWithValue(updater),
      ...overrides,
    ],
  );
  final fixture = _AppearanceFixture(
    container,
    container.read(routerProvider),
    preferences,
    GlobalKey(),
  );
  addTearDown(fixture.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: RepaintBoundary(
        key: fixture.captureKey,
        child: const MadKrapowApp(),
      ),
    ),
  );
  return fixture;
}

class _AppearanceFixture {
  _AppearanceFixture(
    this.container,
    this.router,
    this.preferences,
    this.captureKey,
  );

  final ProviderContainer container;
  final GoRouter router;
  final SharedPreferences preferences;
  final GlobalKey captureKey;

  Future<void> finish(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox.shrink());
    // Drain the existing updater timer after unmount; it checks mounted.
    await tester.pump(const Duration(seconds: 4));
  }

  void dispose() {
    router.dispose();
    container.dispose();
  }
}

class _SyntheticUpdater extends Mock implements GithubUpdater {}

class _SyntheticCart extends CartNotifier {
  @override
  CartState build() => CartState(
    items: [
      CartItem(
        menuItemId: 'preview-krapow',
        name: 'Pad Krapow Chicken',
        unitPrice: 1490,
        quantity: 2,
        selectedModifiers: const [
          SelectedModifier(
            id: 'preview-egg',
            name: 'Fried egg',
            priceDeltaCents: 200,
          ),
        ],
      ),
      CartItem(
        menuItemId: 'preview-tea',
        name: 'Thai Iced Tea',
        unitPrice: 690,
      ),
    ],
  );
}

class _CheckoutRouteProbe extends StatefulWidget {
  const _CheckoutRouteProbe();

  @override
  State<_CheckoutRouteProbe> createState() => _CheckoutRouteProbeState();
}

class _CheckoutRouteProbeState extends State<_CheckoutRouteProbe> {
  @override
  Widget build(BuildContext context) => const Scaffold(body: TextField());
}
