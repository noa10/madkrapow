import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/pos/presentation/widgets/pos_sale_sheet.dart';

const _screenHeight = 1200.0;
const _handleHeight = 48.0;
const _halfHeight = _screenHeight * 0.5 - _handleHeight;
const _defaultHeight = _screenHeight * 0.85 - _handleHeight;
const _fullHeight = _screenHeight - _handleHeight;

Future<void> _pumpSheet(
  WidgetTester tester, {
  double height = _screenHeight,
  VoidCallback? onClose,
}) async {
  tester.view.physicalSize = Size(800, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        resizeToAvoidBottomInset: false,
        body: PosSaleSheet(
          onClose: onClose ?? () {},
          child: const SizedBox.expand(key: Key('sheet-child')),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

double _childHeight(WidgetTester tester) {
  return tester.getSize(find.byKey(const Key('sheet-child'))).height;
}

void main() {
  testWidgets('tapping the handle toggles between full and half height', (
    tester,
  ) async {
    await _pumpSheet(tester);
    final handle = find.byKey(const Key('pos-sale-sheet-handle'));

    expect(_childHeight(tester), closeTo(_defaultHeight, 0.1));

    await tester.tap(handle);
    await tester.pumpAndSettle();
    expect(_childHeight(tester), closeTo(_fullHeight, 0.1));

    await tester.tap(handle);
    await tester.pumpAndSettle();
    expect(_childHeight(tester), closeTo(_halfHeight, 0.1));
  });

  testWidgets('a fast fling snaps to the expanded and collapsed fractions', (
    tester,
  ) async {
    await _pumpSheet(tester);
    final handle = find.byKey(const Key('pos-sale-sheet-handle'));

    await tester.fling(handle, const Offset(0, -400), 1200);
    await tester.pumpAndSettle();
    expect(_childHeight(tester), closeTo(_fullHeight, 0.1));

    await tester.fling(handle, const Offset(0, 400), 1200);
    await tester.pumpAndSettle();
    expect(_childHeight(tester), closeTo(_halfHeight, 0.1));
  });

  testWidgets('a cancelled drag snaps back to the nearest fraction', (
    tester,
  ) async {
    await _pumpSheet(tester);
    final handle = find.byKey(const Key('pos-sale-sheet-handle'));

    final gesture = await tester.startGesture(tester.getCenter(handle));
    await gesture.moveBy(const Offset(0, 20));
    await tester.pump();
    await gesture.moveBy(const Offset(0, 20));
    await tester.pump();
    await gesture.moveBy(const Offset(0, 210));
    await tester.pump();
    await gesture.cancel();
    await tester.pumpAndSettle();

    expect(_childHeight(tester), closeTo(_halfHeight, 0.1));
  });

  testWidgets('the keyboard reduces the space the sheet can use', (
    tester,
  ) async {
    await _pumpSheet(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 350);
    await tester.pumpAndSettle();

    const available = _screenHeight - 350;
    expect(
      _childHeight(tester),
      closeTo(available * 0.85 - _handleHeight, 0.1),
    );
  });

  testWidgets('the close button invokes its callback', (tester) async {
    var closed = false;
    await _pumpSheet(tester, onClose: () => closed = true);

    await tester.tap(find.byKey(const Key('pos-sale-sheet-close')));

    expect(closed, isTrue);
  });

  testWidgets('a viewport shorter than the handle does not overflow', (
    tester,
  ) async {
    await _pumpSheet(tester, height: 40);

    expect(_childHeight(tester), 0);
    expect(tester.takeException(), isNull);
  });
}
