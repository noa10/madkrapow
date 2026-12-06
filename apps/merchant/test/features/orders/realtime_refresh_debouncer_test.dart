import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/orders/presentation/utils/realtime_refresh_debouncer.dart';

void main() {
  group('RealtimeRefreshDebouncer', () {
    testWidgets('coalesces a burst of events into one refresh', (tester) async {
      var refreshes = 0;
      final debouncer = RealtimeRefreshDebouncer(
        window: const Duration(milliseconds: 600),
        onRefresh: () => refreshes++,
      );

      // Five events 100 ms apart: all inside the first window.
      for (var i = 0; i < 5; i++) {
        debouncer.schedule();
        await tester.pump(const Duration(milliseconds: 100));
      }

      expect(refreshes, 0, reason: 'nothing fires before the window elapses');
      await tester.pump(const Duration(milliseconds: 200));
      expect(refreshes, 1, reason: 'the whole burst produced a single refresh');

      debouncer.dispose();
    });

    testWidgets('a steady stream refreshes once per window, not never',
        (tester) async {
      var refreshes = 0;
      final debouncer = RealtimeRefreshDebouncer(
        window: const Duration(milliseconds: 600),
        onRefresh: () => refreshes++,
      );

      // An event every 300 ms for 1.8 s: a trailing debounce would never fire.
      for (var i = 0; i < 6; i++) {
        debouncer.schedule();
        await tester.pump(const Duration(milliseconds: 300));
      }

      expect(refreshes, 3, reason: 'one refresh per elapsed window');

      debouncer.dispose();
    });

    testWidgets('dispose drops a pending refresh', (tester) async {
      var refreshes = 0;
      final debouncer = RealtimeRefreshDebouncer(
        window: const Duration(milliseconds: 600),
        onRefresh: () => refreshes++,
      );

      debouncer.schedule();
      expect(debouncer.isPending, isTrue);

      debouncer.dispose();
      await tester.pump(const Duration(seconds: 2));

      expect(refreshes, 0);
      expect(debouncer.isPending, isFalse);
    });
  });
}
