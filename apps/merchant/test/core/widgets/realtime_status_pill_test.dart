import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/providers/realtime_status_provider.dart';
import 'package:madkrapow_merchant/core/widgets/realtime_status_pill.dart';

class _FixedStatusNotifier extends RealtimeConnectionNotifier {
  _FixedStatusNotifier(this.value);

  final RealtimeConnectionStatus value;

  @override
  RealtimeConnectionStatus build() => value;
}

Widget _app(RealtimeConnectionStatus status) => ProviderScope(
      overrides: [
        realtimeConnectionStatusProvider
            .overrideWith(() => _FixedStatusNotifier(status)),
      ],
      child: MaterialApp(
        home: Scaffold(
          appBar: AppBar(
            title: const Text('Orders'),
            actions: const [RealtimeStatusPill()],
          ),
        ),
      ),
    );

void main() {
  testWidgets('shows Live when the realtime socket is connected', (tester) async {
    await tester.pumpWidget(_app(RealtimeConnectionStatus.connected));

    expect(find.text('Live'), findsOneWidget);
    expect(find.text('Reconnecting…'), findsNothing);
  });

  testWidgets('shows Connecting while the socket is opening', (tester) async {
    await tester.pumpWidget(_app(RealtimeConnectionStatus.connecting));

    expect(find.text('Connecting'), findsOneWidget);
  });

  testWidgets('shows Reconnecting… when the socket drops', (tester) async {
    await tester.pumpWidget(_app(RealtimeConnectionStatus.disconnected));

    expect(find.text('Reconnecting…'), findsOneWidget);
    expect(find.text('Live'), findsNothing);
  });
}
