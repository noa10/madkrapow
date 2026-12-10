import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/settings/data/settings_repository.dart';
import 'package:madkrapow_merchant/features/settings/presentation/widgets/operating_hours_settings_card.dart';
import 'package:madkrapow_merchant/features/settings/providers/settings_providers.dart';
import 'package:mocktail/mocktail.dart';

class MockSettingsRepository extends Mock implements SettingsRepository {}

const _days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const _plain = {'open': '11:00', 'close': '22:00'};
const _split = {
  'open': '11:00',
  'close': '15:00',
  'open2': '17:00',
  'close2': '22:00',
};

StoreOperatingHours _groupedHours() {
  return {
    for (final day in _days)
      day: day == 'fri'
          ? {
              'open': '11:00',
              'close': '12:30',
              'open2': '17:00',
              'close2': '22:00',
            }
          : _plain,
  };
}

void main() {
  late MockSettingsRepository repository;

  setUpAll(() {
    registerFallbackValue(<String, Map<String, String>>{});
  });

  setUp(() {
    repository = MockSettingsRepository();
    when(() => repository.updateOperatingHours(any())).thenAnswer((_) async {});
  });

  Future<void> pumpCard(
    WidgetTester tester, {
    StoreHoursSnapshot? snapshot,
  }) async {
    final value =
        snapshot ??
        StoreHoursSnapshot(hours: _groupedHours(), source: 'store_settings');

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          settingsRepositoryProvider.overrideWithValue(repository),
          operatingHoursProvider.overrideWith((ref) async => value),
        ],
        child: MaterialApp(
          theme: ThemeData.dark(useMaterial3: true),
          home: const Scaffold(
            body: SingleChildScrollView(child: OperatingHoursSettingsCard()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> openEditor(WidgetTester tester) async {
    await tester.tap(find.byKey(const Key('operating-hours-edit')));
    await tester.pumpAndSettle();
  }

  testWidgets('shows grouped 12-hour hours and the edit action', (
    tester,
  ) async {
    await pumpCard(tester);

    expect(find.text('Business hours'), findsOneWidget);
    expect(find.text('Mon – Thu'), findsOneWidget);
    expect(find.text('Fri'), findsOneWidget);
    expect(find.text('Sat – Sun'), findsOneWidget);
    expect(find.text('11:00 AM – 10:00 PM'), findsNWidgets(2));
    expect(
      find.text('11:00 AM – 12:30 PM · 5:00 PM – 10:00 PM'),
      findsOneWidget,
    );
    expect(find.text('7 of 7 days open'), findsOneWidget);
    expect(find.byKey(const Key('operating-hours-edit')), findsOneWidget);
  });

  testWidgets('opens the editor and saves a closed day', (tester) async {
    await pumpCard(tester);
    await openEditor(tester);

    expect(find.text('Edit business hours'), findsOneWidget);
    expect(find.byKey(const Key('operating-hours-day-mon')), findsOneWidget);

    await tester.tap(find.byKey(const Key('operating-hours-day-mon')));
    await tester.pumpAndSettle();

    expect(find.text('Select days & time'), findsOneWidget);
    expect(find.text('Closed all day'), findsOneWidget);

    await tester.tap(find.byKey(const Key('operating-hours-closed')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('operating-hours-apply')));
    await tester.tap(find.byKey(const Key('operating-hours-apply')));
    await tester.pumpAndSettle();

    expect(find.text('Closed'), findsOneWidget);
    await tester.tap(find.byKey(const Key('operating-hours-save')));
    await tester.pumpAndSettle();

    final saved =
        verify(
              () => repository.updateOperatingHours(captureAny()),
            ).captured.single
            as StoreOperatingHours;
    expect(saved['mon'], isNull);
    expect(saved['tue'], _plain);
    expect(find.text('Business hours saved'), findsOneWidget);
  });

  testWidgets('adds a second period from the day sheet', (tester) async {
    await pumpCard(tester);
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-day-mon')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(
      find.byKey(const Key('operating-hours-add-period')),
    );
    await tester.tap(find.byKey(const Key('operating-hours-add-period')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('operating-hours-open-1')), findsOneWidget);
    expect(find.byKey(const Key('operating-hours-close-1')), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('operating-hours-apply')));
    await tester.tap(find.byKey(const Key('operating-hours-apply')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-save')));
    await tester.pumpAndSettle();

    final saved =
        verify(
              () => repository.updateOperatingHours(captureAny()),
            ).captured.single
            as StoreOperatingHours;
    expect(saved['mon'], {
      'open': '11:00',
      'close': '22:00',
      'open2': '22:00',
      'close2': '23:00',
    });
  });

  testWidgets('applies a quick preset to the weekdays', (tester) async {
    final snapshot = StoreHoursSnapshot(
      hours: {for (final day in _days) day: day == 'mon' ? _split : _plain},
      source: 'store_settings',
    );
    await pumpCard(tester, snapshot: snapshot);
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-preset-weekdays')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-save')));
    await tester.pumpAndSettle();

    final saved =
        verify(
              () => repository.updateOperatingHours(captureAny()),
            ).captured.single
            as StoreOperatingHours;
    expect(saved['mon'], _split);
    expect(saved['tue'], _split);
    expect(saved['fri'], _split);
    expect(saved['sat'], _plain);
  });

  testWidgets('explains that Grab owns a pending schedule', (tester) async {
    final snapshot = StoreHoursSnapshot(
      hours: _groupedHours(),
      source: 'grabfood',
      pending: {for (final day in _days) day: _plain},
    );
    await pumpCard(tester, snapshot: snapshot);

    expect(find.textContaining('GrabFood hours are live.'), findsOneWidget);
    expect(
      find.textContaining('A change is waiting for Grab to accept it.'),
      findsOneWidget,
    );

    await openEditor(tester);
    expect(
      find.textContaining('A change is already waiting for Grab to accept it.'),
      findsOneWidget,
    );
  });
}
