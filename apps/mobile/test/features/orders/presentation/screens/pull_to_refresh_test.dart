import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/config/theme.dart';
import 'package:madkrapow_mobile/core/providers/supabase_provider.dart';
import 'package:madkrapow_mobile/features/orders/data/order_repository.dart';
import 'package:madkrapow_mobile/features/orders/presentation/screens/order_detail_screen.dart';
import 'package:madkrapow_mobile/features/orders/presentation/screens/order_history_screen.dart';
import 'package:madkrapow_mobile/features/orders/presentation/widgets/provider_badges.dart';
import 'package:madkrapow_mobile/generated/tables/orders.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

const _orderId = 'ef72d60e-9e92-4b0a-a0a9-cd3b4095780a';

class _MockOrderRepository extends Mock implements OrderRepository {}

class _MockChannel extends Mock implements RealtimeChannel {}

OrdersRow _order() => OrdersRow.fromJson({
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

OrderWithDetails _details() => OrderWithDetails(order: _order());

Future<void> _show(
  WidgetTester tester,
  Widget page, {
  required List<Override> overrides,
}) async {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        supabaseProvider.overrideWith(
          (ref) => throw StateError('No live client in tests'),
        ),
        ...overrides,
      ],
      child: MaterialApp(theme: AppTheme.lightTheme, home: page),
    ),
  );
}

Future<void> _dispose(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pumpAndSettle();
}

void main() {
  late _MockOrderRepository repository;
  late _MockChannel channel;

  setUp(() {
    repository = _MockOrderRepository();
    channel = _MockChannel();
    when(() => channel.unsubscribe()).thenAnswer((_) async => 'ok');
    when(
      () => repository.subscribeToOrder(
        any(),
        onUpdate: any(named: 'onUpdate'),
      ),
    ).thenReturn(channel);
  });

  group('order history', () {
    testWidgets('error state offers Retry and recovers', (tester) async {
      var fail = true;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderHistoryProvider.overrideWith((ref) async {
            if (fail) throw StateError('rpc unavailable');
            return [OrderWithItemCount(order: _order(), itemCount: 1)];
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('rpc unavailable'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);

      fail = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.text('Reorder'), findsOneWidget);
      await _dispose(tester);
    });

    testWidgets('error state supports pull-to-refresh', (tester) async {
      var fail = true;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderHistoryProvider.overrideWith((ref) async {
            if (fail) throw StateError('rpc unavailable');
            return [OrderWithItemCount(order: _order(), itemCount: 1)];
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('rpc unavailable'), findsOneWidget);

      fail = false;
      await tester.fling(
        find.textContaining('rpc unavailable'),
        const Offset(0, 400),
        1200,
      );
      await tester.pumpAndSettle();
      expect(find.text('Reorder'), findsOneWidget);
      await _dispose(tester);
    });

    testWidgets('pull-to-refresh refetches and holds the spinner until done', (
      tester,
    ) async {
      var fetches = 0;
      final second = Completer<List<OrderWithItemCount>>();
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderHistoryProvider.overrideWith((ref) {
            fetches++;
            return fetches == 1
                ? Future.value([
                    OrderWithItemCount(order: _order(), itemCount: 1),
                  ])
                : second.future;
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      await tester.fling(
        find.byType(CustomScrollView),
        const Offset(0, 400),
        1200,
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fetches, 2);
      expect(find.byType(RefreshProgressIndicator), findsOneWidget);

      second.complete([OrderWithItemCount(order: _order(), itemCount: 1)]);
      await tester.pumpAndSettle();
      expect(find.byType(RefreshProgressIndicator), findsNothing);
      await _dispose(tester);
    });

    testWidgets('AppBar refresh button refetches', (tester) async {
      var fetches = 0;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderHistoryProvider.overrideWith((ref) async {
            fetches++;
            return [OrderWithItemCount(order: _order(), itemCount: 1)];
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      await tester.tap(find.byTooltip('Refresh'));
      await tester.pumpAndSettle();
      expect(fetches, 2);
      await _dispose(tester);
    });

    testWidgets('polling pauses while backgrounded and resumes on return', (
      tester,
    ) async {
      var fetches = 0;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderHistoryProvider.overrideWith((ref) async {
            fetches++;
            return [OrderWithItemCount(order: _order(), itemCount: 1)];
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await tester.pump(const Duration(seconds: 12));
      expect(fetches, 1);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 2);

      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 3);
      await _dispose(tester);
    });
  });

  group('order detail', () {
    testWidgets('error state offers Retry and recovers', (tester) async {
      var fail = true;
      await _show(
        tester,
        const OrderDetailScreen(orderId: _orderId),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          orderDetailProvider(_orderId).overrideWith((ref) async {
            if (fail) throw StateError('rpc unavailable');
            return _details();
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('rpc unavailable'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);

      fail = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.byType(ProviderBadges), findsOneWidget);
      await _dispose(tester);
    });

    testWidgets('failed background poll keeps the loaded order on screen', (
      tester,
    ) async {
      var fetches = 0;
      await _show(
        tester,
        const OrderDetailScreen(orderId: _orderId),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          orderDetailProvider(_orderId).overrideWith((ref) async {
            fetches++;
            if (fetches > 1) throw StateError('rpc unavailable');
            return _details();
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.byType(ProviderBadges), findsOneWidget);

      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 2);
      expect(find.byType(ProviderBadges), findsOneWidget);
      expect(find.textContaining('rpc unavailable'), findsNothing);
      await _dispose(tester);
    });

    testWidgets('pull-to-refresh refetches and holds the spinner until done', (
      tester,
    ) async {
      var fetches = 0;
      final second = Completer<OrderWithDetails>();
      await _show(
        tester,
        const OrderDetailScreen(orderId: _orderId),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          orderDetailProvider(_orderId).overrideWith((ref) {
            fetches++;
            return fetches == 1 ? Future.value(_details()) : second.future;
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      await tester.fling(find.byType(ListView), const Offset(0, 400), 1200);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fetches, 2);
      expect(find.byType(RefreshProgressIndicator), findsOneWidget);

      second.complete(_details());
      await tester.pumpAndSettle();
      expect(find.byType(RefreshProgressIndicator), findsNothing);
      await _dispose(tester);
    });

    testWidgets('AppBar refresh button refetches', (tester) async {
      var fetches = 0;
      await _show(
        tester,
        const OrderDetailScreen(orderId: _orderId),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          orderDetailProvider(_orderId).overrideWith((ref) async {
            fetches++;
            return _details();
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      await tester.tap(find.byTooltip('Refresh'));
      await tester.pumpAndSettle();
      expect(fetches, 2);
      await _dispose(tester);
    });
  });
}
