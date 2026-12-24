import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/config/theme.dart';
import 'package:madkrapow_mobile/core/providers/supabase_provider.dart';
import 'package:madkrapow_mobile/features/orders/data/order_repository.dart';
import 'package:madkrapow_mobile/features/orders/models/date_filter.dart';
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

/// Query derived from the date filter without touching Supabase auth.
Override _testQuery() => orderHistoryQueryProvider.overrideWith((ref) {
  final filter = ref.watch(orderDateFilterProvider);
  return OrderHistoryQuery(
    userId: 'test-user',
    dayStart: filter.dayStart,
    dayEnd: filter.dayEnd,
  );
});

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
      () =>
          repository.subscribeToOrder(any(), onUpdate: any(named: 'onUpdate')),
    ).thenReturn(channel);
  });

  group('order history', () {
    testWidgets('error state offers Retry and recovers', (tester) async {
      var fail = true;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) async {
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
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) async {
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
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) {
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
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) async {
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
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) async {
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

    testWidgets('a failed date switch never shows the previous day\'s orders', (
      tester,
    ) async {
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day);
      final tomorrow = today.add(const Duration(days: 1));
      when(
        () => repository.fetchOrderHistory(
          any(),
          startDate: any(named: 'startDate'),
          endDate: any(named: 'endDate'),
        ),
      ).thenAnswer((invocation) async {
        final start = invocation.namedArguments[#startDate] as DateTime;
        if (start == today) {
          return [OrderWithItemCount(order: _order(), itemCount: 1)];
        }
        throw StateError('day B failed');
      });

      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          _testQuery(),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.text('Reorder'), findsOneWidget);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(OrderHistoryScreen)),
      );
      container.read(orderDateFilterProvider.notifier).state = DateFilter(
        date: tomorrow,
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('day B failed'), findsOneWidget);
      expect(find.text('Reorder'), findsNothing);
      await _dispose(tester);
    });

    testWidgets('a failed same-day poll keeps the loaded orders on screen', (
      tester,
    ) async {
      var fail = false;
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) async {
            if (fail) throw StateError('rpc unavailable');
            return [OrderWithItemCount(order: _order(), itemCount: 1)];
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.text('Reorder'), findsOneWidget);

      fail = true;
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('Reorder'), findsOneWidget);
      expect(find.textContaining('rpc unavailable'), findsNothing);
      await _dispose(tester);
    });

    testWidgets('polling waits for a slow pull-to-refresh to finish', (
      tester,
    ) async {
      var fetches = 0;
      final slow = Completer<List<OrderWithItemCount>>();
      await _show(
        tester,
        const OrderHistoryScreen(),
        overrides: [
          _testQuery(),
          orderHistoryProvider.overrideWith((ref, query) {
            fetches++;
            return fetches == 1
                ? Future.value([
                    OrderWithItemCount(order: _order(), itemCount: 1),
                  ])
                : slow.future;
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

      await tester.pump(const Duration(seconds: 12));
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 2);

      slow.complete([OrderWithItemCount(order: _order(), itemCount: 1)]);
      await tester.pumpAndSettle();
      expect(fetches, 2);
      expect(find.byType(RefreshProgressIndicator), findsNothing);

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

    testWidgets('polling waits for a slow pull-to-refresh to finish', (
      tester,
    ) async {
      var fetches = 0;
      final slow = Completer<OrderWithDetails>();
      await _show(
        tester,
        const OrderDetailScreen(orderId: _orderId),
        overrides: [
          orderRepositoryProvider.overrideWithValue(repository),
          orderDetailProvider(_orderId).overrideWith((ref) {
            fetches++;
            return fetches == 1 ? Future.value(_details()) : slow.future;
          }),
        ],
      );
      await tester.pumpAndSettle();
      expect(fetches, 1);

      await tester.fling(find.byType(ListView), const Offset(0, 400), 1200);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fetches, 2);

      await tester.pump(const Duration(seconds: 12));
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 2);

      slow.complete(_details());
      await tester.pumpAndSettle();
      expect(fetches, 2);
      expect(find.byType(RefreshProgressIndicator), findsNothing);

      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 100));
      expect(fetches, 3);
      await _dispose(tester);
    });
  });
}
