import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

Widget _host(
  Widget child, {
  bool disableAnimations = false,
  double textScale = 1,
}) {
  return MaterialApp(
    home: Builder(
      builder: (context) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          disableAnimations: disableAnimations,
          textScaler: TextScaler.linear(textScale),
        ),
        child: Scaffold(
          body: Align(alignment: Alignment.topLeft, child: child),
        ),
      ),
    ),
  );
}

const _text = 'Fresh Thai street food, cooked to order — order now';

void main() {
  testWidgets('renders the copy, repeated to fill the viewport', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: _text,
          backgroundColor: Color(0xFF00B14F),
          textColor: Colors.white,
        ),
      ),
    );

    expect(find.text(_text), findsWidgets);
    // Two halves, each with at least one copy, make the loop seamless.
    expect(find.text(_text).evaluate().length, greaterThanOrEqualTo(2));
  });

  testWidgets('honors the background color and bar height', (tester) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: _text,
          backgroundColor: Color(0xFFE23744),
          textColor: Colors.white,
          height: 40,
        ),
      ),
    );

    final container = tester.widget<Container>(
      find.byKey(const Key('notice-marquee-bar')),
    );
    expect((container.constraints?.maxHeight), 40);
    expect(container.color, const Color(0xFFE23744));
  });

  testWidgets('shows a single static copy when animations are disabled', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: _text,
          backgroundColor: Color(0xFF00B14F),
          textColor: Colors.white,
        ),
        disableAnimations: true,
      ),
    );

    expect(find.text(_text), findsOneWidget);
  });

  testWidgets('exposes the copy to screen readers once', (tester) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: _text,
          backgroundColor: Color(0xFF00B14F),
          textColor: Colors.white,
        ),
      ),
    );

    expect(find.bySemanticsLabel(_text), findsOneWidget);
  });

  testWidgets('tapping pauses and resumes the marquee', (tester) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: _text,
          backgroundColor: Color(0xFF00B14F),
          textColor: Colors.white,
        ),
      ),
    );

    await tester.tap(find.byType(NoticeMarquee));
    await tester.pump(const Duration(seconds: 1));

    expect(tester.takeException(), isNull);
    expect(find.text(_text), findsWidgets);
  });

  test('parses hex colors with and without the hash', () {
    expect(noticeColorFromHex('#00B14F'), const Color(0xFF00B14F));
    expect(noticeColorFromHex('ffffff'), const Color(0xFFFFFFFF));
    expect(noticeColorFromHex('#fff'), const Color(0xFFFFFFFF));
    expect(noticeColorFromHex('nope'), isNull);
    expect(noticeColorFromHex(null), isNull);
  });

  testWidgets('fills the viewport when the text is scaled up', (tester) async {
    await tester.pumpWidget(
      _host(
        const NoticeMarquee(
          text: 'Order now',
          backgroundColor: Color(0xFF00B14F),
          textColor: Colors.white,
        ),
        textScale: 2,
      ),
    );

    // The measured label width must use the text scaler, so both halves still
    // cover the viewport instead of leaving a gap as the track scrolls.
    final viewportWidth =
        tester.view.physicalSize.width / tester.view.devicePixelRatio;
    final trackWidth = tester.getSize(find.byType(Row).first).width;
    expect(trackWidth / 2, greaterThanOrEqualTo(viewportWidth));
    expect(find.text('Order now').evaluate().length, greaterThanOrEqualTo(2));
  });

  testWidgets('does not start ticking when the speed changes under reduced '
      'motion', (tester) async {
    Widget build(int speedSeconds) => _host(
      NoticeMarquee(
        text: _text,
        speedSeconds: speedSeconds,
        backgroundColor: const Color(0xFF00B14F),
        textColor: Colors.white,
      ),
      disableAnimations: true,
    );

    await tester.pumpWidget(build(24));
    await tester.pumpWidget(build(60));

    // A running ticker would make this loop forever.
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
