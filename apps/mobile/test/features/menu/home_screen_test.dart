import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/menu/data/grab_reviews_repository.dart';
import 'package:madkrapow_mobile/features/menu/presentation/screens/home_screen.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/grab_order_pill.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/home_hero.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/how_to_order_section.dart';
import 'package:madkrapow_mobile/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_mobile/features/menu/providers/promo_preview_provider.dart';
import 'package:madkrapow_mobile/features/profile/data/store_settings_repository.dart';
import 'package:madkrapow_mobile/generated/tables/store_settings.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import 'menu_test_data.dart';

const _reviewSummary = GrabReviewSummary(
  averageRating: 4.8,
  reviewCount: 128,
  quotes: [
    GrabReview(
      id: 'review-1',
      rating: 5,
      description:
          'The basil chicken rice is fiery and fragrant, and the fried '
          'egg is perfect.',
      customerName: 'Aina',
      reviewCreatedAt: '2026-12-01T10:00:00Z',
    ),
    GrabReview(
      id: 'review-2',
      rating: 5,
      description:
          'Fast delivery and the food still arrived hot. Will order again.',
      customerName: '',
      reviewCreatedAt: '2026-11-30T10:00:00Z',
    ),
  ],
);

List<Override> _homeOverrides(
  List<CategoryWithMenuItems> categories, {
  required GrabReviewSummary? reviewSummary,
}) {
  return <Override>[
    categoriesWithItemsProvider.overrideWith((ref) async => categories),
    grabReviewSummaryProvider.overrideWith((ref) async => reviewSummary),
    storeOpenProvider.overrideWithValue(true),
    storeSettingsProvider.overrideWith(
      (ref) async => StoreSettingsRow.fromJson(const {
        'delivery_enabled': true,
        'pickup_enabled': true,
      }),
    ),
    menuRealtimeWatcherProvider.overrideWith((ref) {}),
    menuPeriodicRefreshProvider.overrideWith((ref) => null),
    promoRealtimeWatcherProvider.overrideWith((ref) {}),
    brandingRealtimeWatcherProvider.overrideWith((ref) {}),
    storeBrandingProvider.overrideWith(
      (ref) => const StoreBranding(storeName: 'Mad Krapow'),
    ),
    for (final item in categories.expand((category) => category.menuItems))
      promoPreviewProvider(item.item.id).overrideWith((ref) async => null),
  ];
}

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('home renders the catalog and searches in ${brightness.name}', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(393, 852);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final categories = testHomeCategories();

      await tester.pumpWidget(
        ProviderScope(
          overrides: _homeOverrides(categories, reviewSummary: _reviewSummary),
          child: MaterialApp(
            theme: brightness == Brightness.light
                ? AppTheme.lightTheme
                : AppTheme.darkTheme,
            home: const HomeScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Hot, Fiery Phad Kra Phao.'), findsOneWidget);

      // The hero is deliberately tall on a phone; bring the menu into view.
      await tester.drag(find.byType(CustomScrollView), const Offset(0, -320));
      await tester.pumpAndSettle();

      expect(
        find.byKey(
          const ValueKey('menu-category-category-mains'),
          skipOffstage: false,
        ),
        findsOneWidget,
      );
      expect(find.text('Phad Kra Phao'), findsOneWidget);
      expect(find.text('Thai Iced Tea'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.enterText(find.byType(TextField), 'Thai');
      await tester.pumpAndSettle();

      // The result sits just below the fold after the field scrolls into view.
      expect(find.text('Thai Iced Tea', skipOffstage: false), findsOneWidget);
      expect(
        find.text('Chicken Krapow Rice', skipOffstage: false),
        findsNothing,
      );
      expect(
        find.byKey(
          const ValueKey('menu-category-category-drinks'),
          skipOffstage: false,
        ),
        findsOneWidget,
      );
      expect(
        find.byKey(
          const ValueKey('menu-category-category-mains'),
          skipOffstage: false,
        ),
        findsNothing,
      );

      await tester.tap(find.byTooltip('Clear search'));
      await tester.pumpAndSettle();

      expect(
        find.byKey(
          const ValueKey('menu-category-category-mains'),
          skipOffstage: false,
        ),
        findsOneWidget,
      );
      expect(find.text('Phad Kra Phao', skipOffstage: false), findsOneWidget);
      expect(find.text('Thai Iced Tea', skipOffstage: false), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.scrollUntilVisible(
        find.text('Chicken Krapow Rice'),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();

      expect(find.text('Chicken Krapow Rice'), findsOneWidget);
      expect(find.text('Mains', skipOffstage: false), findsWidgets);
      expect(find.text('Drinks', skipOffstage: false), findsWidgets);
      expect(tester.takeException(), isNull);

      await tester.scrollUntilVisible(
        find.text('What our customers say'),
        800,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();

      expect(find.text('LOVED ON GRABFOOD'), findsOneWidget);
      expect(find.text('4.8'), findsOneWidget);
      expect(find.text('from 128 GrabFood reviews'), findsOneWidget);
      expect(
        find.textContaining('The basil chicken rice', skipOffstage: false),
        findsOneWidget,
      );
      expect(
        find.text('GrabFood customer', skipOffstage: false),
        findsOneWidget,
      );
      expect(
        find.text('Leave a review on GrabFood', skipOffstage: false),
        findsOneWidget,
      );

      await tester.scrollUntilVisible(
        find.text('Two ways to order'),
        800,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      // Both entry points render exactly one Grab pill; scoped so unrelated
      // text elsewhere on the page cannot satisfy the assertion.
      expect(
        find.descendant(
          of: find.byType(HomeHero, skipOffstage: false),
          matching: find.byType(GrabOrderPill, skipOffstage: false),
          skipOffstage: false,
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byType(HowToOrderSection, skipOffstage: false),
          matching: find.byType(GrabOrderPill, skipOffstage: false),
          skipOffstage: false,
        ),
        findsOneWidget,
      );
      expect(find.text('Order direct', skipOffstage: false), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('How it works'),
        800,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      expect(find.text('Pick your dish', skipOffstage: false), findsOneWidget);
      expect(
        find.text('Wait for delivery', skipOffstage: false),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('hides the reviews section when no summary is available', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(393, 852);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final categories = testHomeCategories();

    await tester.pumpWidget(
      ProviderScope(
        overrides: _homeOverrides(categories, reviewSummary: null),
        child: MaterialApp(theme: AppTheme.darkTheme, home: const HomeScreen()),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Hot, Fiery Phad Kra Phao.'), findsOneWidget);
    expect(
      find.byKey(const Key('grab-reviews'), skipOffstage: false),
      findsNothing,
    );
    expect(find.text('LOVED ON GRABFOOD', skipOffstage: false), findsNothing);
    expect(find.text('Two ways to order', skipOffstage: false), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
