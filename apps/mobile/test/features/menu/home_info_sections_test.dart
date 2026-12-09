import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/grab_order_pill.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/how_it_works_section.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/how_to_order_section.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

void main() {
  testWidgets('HowToOrderSection renders both channels and browses the menu', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(393, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    var browsed = false;
    var grabbed = false;
    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.darkTheme,
        home: Scaffold(
          body: SingleChildScrollView(
            child: HowToOrderSection(
              onBrowseMenu: () => browsed = true,
              onGrabFoodTap: () => grabbed = true,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Two ways to order'), findsOneWidget);
    expect(find.text('Order on GrabFood'), findsOneWidget);
    expect(find.byType(GrabOrderPill), findsOneWidget);
    expect(find.text('Order direct'), findsOneWidget);

    await tester.ensureVisible(find.byType(GrabOrderPill));
    await tester.tap(find.byType(GrabOrderPill));
    expect(grabbed, isTrue);

    await tester.ensureVisible(find.text('Browse the menu'));
    await tester.tap(find.text('Browse the menu'));
    expect(browsed, isTrue);
  });

  testWidgets('HowToOrderSection adapts copy when delivery is off', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(393, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.darkTheme,
        home: const Scaffold(
          body: SingleChildScrollView(
            child: HowToOrderSection(
              deliveryEnabled: false,
              pickupEnabled: true,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Order for pickup or Grab'), findsOneWidget);
    expect(find.text('Order for pickup'), findsOneWidget);
    expect(find.text('Order direct'), findsNothing);
    expect(find.textContaining('The Lalamove fee is calculated'), findsNothing);
  });

  testWidgets('HowToOrderSection shows a paused message when both are off', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(393, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: HowToOrderSection(
              deliveryEnabled: false,
              pickupEnabled: false,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Order through GrabFood'), findsOneWidget);
    // Subtitle and the direct card both carry the paused copy.
    expect(
      find.textContaining("We're not taking app orders"),
      findsNWidgets(2),
    );
  });

  testWidgets('HowItWorksSection renders all four steps', (tester) async {
    tester.view.physicalSize = const Size(393, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.darkTheme,
        home: const Scaffold(
          body: SingleChildScrollView(child: HowItWorksSection()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('How it works'), findsOneWidget);
    expect(find.text('Pick your dish'), findsOneWidget);
    expect(find.text('Enter your address'), findsOneWidget);
    expect(find.text('Review & pay'), findsOneWidget);
    expect(find.text('Wait for delivery'), findsOneWidget);
    expect(find.text('STEP 01'), findsOneWidget);
    expect(find.text('STEP 04'), findsOneWidget);
  });
}
