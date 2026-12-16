import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/orders/presentation/widgets/orders_status_tabs.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../../../support/appearance_matrix.dart';

void main() {
  testUITheme('shows live counts including zero and leaves History unbadged', (
    tester,
  ) async {
    await tester.pumpWidget(const _TabsHost());
    expect(find.text('0'), findsOneWidget);
    expect(find.text('200+'), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
    expect(
      tester.getCenter(find.text('0')).dx,
      greaterThan(tester.getCenter(find.text('Preparing')).dx),
    );
    await tester.tap(find.text('200+'));
    await tester.pumpAndSettle();
    await tester.pumpWidget(const _TabsHost(counts: [1, 200, null, null]));
    expect(find.text('200+'), findsNothing);
    expect(find.text('3'), findsNothing);
    expect(find.text('1'), findsOneWidget);
    expect(
      tester.widget<Text>(find.text('200')).style?.color,
      AppColors.onAccent,
    );
    expect(find.byType(Text), findsNWidgets(7));
  });

  testUITheme('renders pill tabs and syncs taps with the TabController', (
    tester,
  ) async {
    await tester.pumpWidget(const _TabsHost());

    final tabs = tester.widget<OrdersStatusTabs>(find.byType(OrdersStatusTabs));
    expect(tabs.controller.index, 0);
    expect(
      tester.widget<Text>(find.text('Preparing')).style?.color,
      AppColors.onAccent,
    );
    expect(
      tester.widget<Text>(find.text('Ready')).style?.color,
      AppColors.forBrightness(merchantFixtureTheme.brightness).muted,
    );

    await tester.tap(find.text('Ready'));
    await tester.pumpAndSettle();

    expect(tabs.controller.index, 1);
    expect(
      tester.widget<Text>(find.text('Ready')).style?.color,
      AppColors.onAccent,
    );
    expect(
      tester.widget<Text>(find.text('Preparing')).style?.color,
      AppColors.forBrightness(merchantFixtureTheme.brightness).muted,
    );
  });

  testUITheme('stretches the four tabs across the full bar', (tester) async {
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(const _TabsHost());

    // 400 wide, minus 32 of side padding and 24 of gaps, split four ways.
    for (final label in ['Preparing', 'Ready', 'Upcoming', 'History']) {
      final pill = find
          .ancestor(of: find.text(label), matching: find.byType(InkWell))
          .first;
      expect(tester.getSize(pill).width, closeTo(86, 0.5));
    }
    expect(
      tester.getCenter(find.text('200+')).dy,
      greaterThan(tester.getCenter(find.text('Ready')).dy),
    );
    expect(tester.takeException(), isNull);
  });
}

class _TabsHost extends StatefulWidget {
  const _TabsHost({this.counts = const [0, 201, 3, null]});
  final List<int?> counts;

  @override
  State<_TabsHost> createState() => _TabsHostState();
}

class _TabsHostState extends State<_TabsHost>
    with SingleTickerProviderStateMixin {
  late final TabController _controller = TabController(length: 4, vsync: this);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      theme: merchantFixtureTheme,
      home: Scaffold(
        appBar: AppBar(
          title: const Text('Orders'),
          bottom: PreferredSize(
            preferredSize: const Size.fromHeight(OrdersStatusTabs.height),
            child: OrdersStatusTabs(
              controller: _controller,
              counts: widget.counts,
              labels: const ['Preparing', 'Ready', 'Upcoming', 'History'],
            ),
          ),
        ),
      ),
    );
  }
}
