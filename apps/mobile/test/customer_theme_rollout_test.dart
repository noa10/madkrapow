import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/core/providers/supabase_provider.dart';
import 'package:madkrapow_mobile/features/auth/presentation/screens/sign_in_screen.dart';
import 'package:madkrapow_mobile/features/checkout/presentation/screens/checkout_screen.dart';
import 'package:madkrapow_mobile/features/checkout/presentation/screens/order_success_screen.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/home_menu_states.dart';
import 'package:madkrapow_mobile/features/menu/providers/menu_providers.dart';
import 'package:madkrapow_mobile/features/menu/providers/promo_preview_provider.dart';
import 'package:madkrapow_mobile/features/orders/data/order_repository.dart';
import 'package:madkrapow_mobile/features/orders/presentation/screens/order_detail_screen.dart';
import 'package:madkrapow_mobile/features/orders/presentation/screens/order_history_screen.dart';
import 'package:madkrapow_mobile/features/orders/presentation/widgets/provider_badges.dart';
import 'package:madkrapow_mobile/features/profile/data/profile_repository.dart';
import 'package:madkrapow_mobile/features/profile/presentation/screens/address_management_screen.dart';
import 'package:madkrapow_mobile/features/profile/presentation/screens/contact_management_screen.dart';
import 'package:madkrapow_mobile/features/profile/presentation/screens/profile_screen.dart';
import 'package:madkrapow_mobile/generated/tables/customers.dart';
import 'package:madkrapow_mobile/generated/tables/orders.dart';
import 'package:madkrapow_mobile/generated/tables/store_settings.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:mocktail/mocktail.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

void main() {
  setUpAll(() => registerFallbackValue(_noOp));
  test('Light payment and delivery badges keep readable label contrast', () {
    const light = Brightness.light;
    final palette = AppColors.forBrightness(light);
    final foregrounds = [
      for (final provider in PaymentProvider.values)
        paymentColor(provider, brightness: light),
      for (final provider in DeliveryProvider.values)
        deliveryColor(provider, brightness: light),
    ];
    for (final foreground in foregrounds) {
      final backdrop = Color.alphaBlend(
        foreground.withValues(alpha: 0.12),
        palette.background,
      );
      final ratio =
          (backdrop.computeLuminance() + 0.05) /
          (foreground.computeLuminance() + 0.05);
      expect(ratio, greaterThanOrEqualTo(4.5));
    }
    expect(paymentColor(PaymentProvider.stripe), const Color(0xFFA78BFA));
  });
  for (final brightness in Brightness.values) {
    group(brightness.name, () {
      final theme = brightness == Brightness.light
          ? AppTheme.lightTheme
          : AppTheme.darkTheme;

      testWidgets('menu loading, offline retry, unavailable and empty search', (
        tester,
      ) async {
        await _show(tester, theme, const MenuLoadingState());
        expect(find.text('Loading the menu…'), findsOneWidget);
        expect(find.byType(CircularProgressIndicator), findsOneWidget);

        var retries = 0;
        await _show(tester, theme, MenuErrorState(onRetry: () => retries++));
        expect(
          find.text('Check your connection and try again.'),
          findsOneWidget,
        );
        final offlineIcon = tester.widget<Icon>(
          find.byIcon(Icons.cloud_off_outlined),
        );
        expect(offlineIcon.color, AppColors.forBrightness(brightness).muted);
        await tester.tap(find.text('Try again'));
        expect(retries, 1);

        var clears = 0;
        await _show(
          tester,
          theme,
          MenuNoResultsState(query: 'Fixture', onClear: () => clears++),
        );
        expect(find.text('No items match “Fixture”'), findsOneWidget);
        await tester.tap(find.text('Clear search'));
        expect(clears, 1);

        await _show(tester, theme, const MenuUnavailableState());
        expect(
          find.text('No menu items available at the moment.'),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
      });

      testWidgets('actual auth and profile screens render without auth calls', (
        tester,
      ) async {
        SharedPreferences.setMockInitialValues({});
        PackageInfo.setMockInitialValues(
          appName: 'Fixture',
          packageName: 'fixture.invalid',
          version: '1.0.0',
          buildNumber: '1',
          buildSignature: '',
        );
        await _show(tester, theme, const SignInScreen());
        await tester.pumpAndSettle();
        expect(find.text('Continue as Guest'), findsOneWidget);
        expect(
          Theme.of(tester.element(find.byType(SignInScreen))).brightness,
          brightness,
        );

        final overrides = [
          profileProvider.overrideWith((ref) async => _profile()),
        ];
        await _show(tester, theme, const ProfileScreen(), overrides: overrides);
        await tester.pumpAndSettle();
        expect(find.text('More'), findsOneWidget);
        expect(find.text('Saved Addresses'), findsOneWidget);
        await _show(
          tester,
          theme,
          const AddressManagementScreen(),
          overrides: overrides,
        );
        await tester.pumpAndSettle();
        expect(find.text('Saved Addresses'), findsOneWidget);
        await _show(
          tester,
          theme,
          const ContactManagementScreen(),
          overrides: overrides,
        );
        await tester.pumpAndSettle();
        expect(find.text('Saved Contacts'), findsOneWidget);
        expect(tester.takeException(), isNull);
      });

      testWidgets('checkout keeps verification and store-closed gates', (
        tester,
      ) async {
        final shared = <Override>[
          currentUserProvider.overrideWithValue(_user),
          promoRealtimeWatcherProvider.overrideWith((ref) {}),
          profileProvider.overrideWith((ref) async => _profile()),
          storeOpenProvider.overrideWithValue(false),
          storeSettingsProvider.overrideWith(
            (ref) async => StoreSettingsRow.fromJson({
              'delivery_enabled': true,
              'pickup_enabled': true,
            }),
          ),
        ];
        await _show(
          tester,
          theme,
          const CheckoutScreen(),
          overrides: [
            ...shared,
            isEmailVerifiedProvider.overrideWithValue(false),
          ],
        );
        await tester.pumpAndSettle();
        expect(find.text('Verify your email to checkout'), findsOneWidget);

        await _show(
          tester,
          theme,
          const CheckoutScreen(),
          overrides: [
            ...shared,
            isEmailVerifiedProvider.overrideWithValue(true),
          ],
        );
        await tester.pumpAndSettle();
        expect(find.text('We are currently closed'), findsOneWidget);
        final pay = find.widgetWithText(
          FilledButton,
          'Closed — ordering is unavailable',
        );
        await tester.ensureVisible(pay);
        expect(tester.widget<FilledButton>(pay).onPressed, isNull);
        expect(tester.takeException(), isNull);
      });

      testWidgets(
        'order history, tracking and payment confirmation use local fixtures',
        (tester) async {
          final order = OrdersRow.fromJson({
            'id': _orderId,
            'order_number': 'MK-FIXTURE',
            'status': 'preparing',
            'delivery_type': 'delivery',
            'fulfillment_type': 'asap',
            'subtotal_cents': 1800,
            'delivery_fee_cents': 400,
            'total_cents': 2200,
            'created_at': '2026-01-15T12:00:00Z',
            'updated_at': '2026-01-15T12:00:00Z',
          });
          final details = OrderWithDetails(order: order);
          await _show(
            tester,
            theme,
            const OrderHistoryScreen(),
            overrides: [
              orderHistoryQueryProvider.overrideWithValue(
                OrderHistoryQuery(
                  userId: 'test-user',
                  dayStart: DateTime(2026, 1, 15),
                  dayEnd: DateTime(2026, 1, 15, 23, 59, 59),
                ),
              ),
              orderHistoryProvider.overrideWith(
                (ref, query) async => [
                  OrderWithItemCount(order: order, itemCount: 1),
                ],
              ),
            ],
          );
          await tester.pumpAndSettle();
          expect(find.text('Food Orders'), findsOneWidget);
          expect(find.byType(ProviderBadges), findsOneWidget);

          final repository = _OfflineOrders();
          final channel = _OfflineChannel();
          when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
          when(
            () => repository.subscribeToOrder(
              _orderId,
              onUpdate: any(named: 'onUpdate'),
            ),
          ).thenReturn(channel);
          when(
            () => repository.fetchOrderDetails(_orderId),
          ).thenAnswer((_) async => details);
          final orderOverride = orderRepositoryProvider.overrideWithValue(
            repository,
          );

          await _show(
            tester,
            theme,
            const OrderDetailScreen(orderId: _orderId),
            overrides: [orderOverride],
          );
          await tester.pumpAndSettle();
          expect(find.byType(AppBar), findsOneWidget);
          expect(find.byType(ProviderBadges), findsOneWidget);

          await _show(
            tester,
            theme,
            const OrderSuccessScreen(orderId: _orderId),
            overrides: [orderOverride],
          );
          expect(find.text('Confirming Payment'), findsOneWidget);
          await tester.pump(const Duration(seconds: 3));
          await tester.pumpAndSettle();
          expect(find.text('Payment Confirmed!'), findsOneWidget);
          expect(tester.takeException(), isNull);
          await tester.pumpWidget(const SizedBox.shrink());
        },
      );
    });
  }
}

Future<void> _show(
  WidgetTester tester,
  ThemeData theme,
  Widget page, {
  List<Override> overrides = const [],
}) async {
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        supabaseProvider.overrideWith(
          (ref) => throw StateError('No live client in Customer tests'),
        ),
        ...overrides,
      ],
      child: MaterialApp(theme: theme, home: page),
    ),
  );
}

const _orderId = 'fixture-order';
void _noOp() {}
const _user = User(
  id: 'fixture-user',
  appMetadata: {},
  userMetadata: {},
  aud: 'authenticated',
  createdAt: '2026-01-01T00:00:00Z',
);

CustomerProfile _profile() => CustomerProfile(
  customer: CustomersRow.fromJson({
    'id': 'fixture-customer',
    'auth_user_id': 'fixture-user',
    'name': 'Fixture Customer',
  }),
);

class _OfflineOrders extends Mock implements OrderRepository {}

class _OfflineChannel extends Mock implements RealtimeChannel {}
