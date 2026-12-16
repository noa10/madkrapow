import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/settings/data/settings_repository.dart';
import 'package:madkrapow_merchant/features/settings/presentation/widgets/operating_hours_settings_card.dart';
import 'package:madkrapow_merchant/features/settings/providers/settings_providers.dart';
import 'package:mocktail/mocktail.dart';

import '../../../../support/appearance_matrix.dart';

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
    Future<StoreHoursSnapshot> Function()? load,
  }) async {
    final value =
        snapshot ??
        StoreHoursSnapshot(hours: _groupedHours(), source: 'store_settings');

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          settingsRepositoryProvider.overrideWithValue(repository),
          operatingHoursProvider.overrideWith(
            (ref) async => load == null ? value : await load(),
          ),
        ],
        child: MaterialApp(
          theme: merchantFixtureTheme,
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

  testUITheme('shows grouped 12-hour hours and the edit action', (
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

  testUITheme('opens the editor and saves a closed day', (tester) async {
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

  testUITheme('adds a second period from the day sheet', (tester) async {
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

  testUITheme('applies a quick preset to the weekdays', (tester) async {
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

  testUITheme('explains that Grab owns a pending schedule', (tester) async {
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

  testUITheme('keeps Grab live hours while staging a saved schedule', (
    tester,
  ) async {
    final initial = StoreHoursSnapshot(
      hours: {for (final day in _days) day: _plain},
      source: 'grabfood',
    );
    final refresh = Completer<StoreHoursSnapshot>();
    var loads = 0;
    await pumpCard(
      tester,
      load: () {
        loads++;
        return loads == 1 ? Future.value(initial) : refresh.future;
      },
    );
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-day-mon')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-closed')));
    await tester.pumpAndSettle();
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
    expect(saved['mon'], isNull);
    expect(find.text('Every day'), findsOneWidget);
    expect(find.text('11:00 AM – 10:00 PM'), findsOneWidget);
    expect(
      find.textContaining('A change is waiting for Grab to accept it.'),
      findsOneWidget,
    );

    refresh.complete(initial);
    await tester.pumpAndSettle();
  });

  testUITheme('keeps the saved snapshot visible while refetching', (
    tester,
  ) async {
    final initial = StoreHoursSnapshot(
      hours: {for (final day in _days) day: _plain},
      source: 'store_settings',
    );
    final refresh = Completer<StoreHoursSnapshot>();
    var loads = 0;
    await pumpCard(
      tester,
      load: () {
        loads++;
        return loads == 1 ? Future.value(initial) : refresh.future;
      },
    );
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-day-mon')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-closed')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('operating-hours-apply')));
    await tester.tap(find.byKey(const Key('operating-hours-apply')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-save')));
    await tester.pumpAndSettle();

    expect(find.text('Mon'), findsOneWidget);
    expect(find.text('Closed'), findsOneWidget);
    expect(find.text('Tue – Sun'), findsOneWidget);
    expect(find.text('Every day'), findsNothing);

    refresh.complete(initial);
    await tester.pumpAndSettle();
  });

  testUITheme('falls back to the default weekend preset when closed', (
    tester,
  ) async {
    final snapshot = StoreHoursSnapshot(
      hours: {
        for (final day in _days)
          day: day == 'mon'
              ? _split
              : (day == 'sat' || day == 'sun' ? null : _plain),
      },
      source: 'store_settings',
    );
    await pumpCard(tester, snapshot: snapshot);
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-preset-weekend')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-save')));
    await tester.pumpAndSettle();

    final saved =
        verify(
              () => repository.updateOperatingHours(captureAny()),
            ).captured.single
            as StoreOperatingHours;
    expect(saved['sat'], _plain);
    expect(saved['sun'], _plain);
    expect(saved['mon'], _split);
  });

  testUITheme('applies one day sheet edit to multiple selected days', (
    tester,
  ) async {
    await pumpCard(tester);
    await openEditor(tester);

    await tester.tap(find.byKey(const Key('operating-hours-day-mon')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-sheet-day-tue')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('operating-hours-closed')));
    await tester.pumpAndSettle();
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
    expect(saved['mon'], isNull);
    expect(saved['tue'], isNull);
    expect(saved['wed'], _plain);
  });
}
