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
const _split = {'open': '11:00', 'close': '15:00', 'open2': '17:00', 'close2': '22:00'};

/// Split lunch/dinner on Monday, plain hours the rest of the week.
StoreOperatingHours _hours() => {
  for (final day in _days) day: day == 'mon' ? _split : _plain,
};

void main() {
  late MockSettingsRepository repository;

  setUpAll(() {
    registerFallbackValue(<String, Map<String, String>>{});
  });

  setUp(() {
    repository = MockSettingsRepository();
    when(
      () => repository.updateOperatingHours(any()),
    ).thenAnswer((_) async {});
  });

  Future<void> pumpCard(WidgetTester tester) async {
    final snapshot = StoreHoursSnapshot(
      hours: _hours(),
      source: 'store_settings',
    );
    when(
      () => repository.fetchOperatingHours(),
    ).thenAnswer((_) async => snapshot);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          settingsRepositoryProvider.overrideWithValue(repository),
          operatingHoursProvider.overrideWith((ref) async => snapshot),
        ],
        child: const MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: OperatingHoursSettingsCard(),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('shows both windows of a split day', (tester) async {
    await pumpCard(tester);

    // 'Closes 15:00' only exists as Monday's first-window close, and
    // 'Reopens 17:00' only as its dinner start.
    expect(find.text('Closes 15:00'), findsOneWidget);
    expect(find.text('Reopens 17:00'), findsOneWidget);
  });

  testWidgets('adds a dinner window to a single-window day', (tester) async {
    await pumpCard(tester);

    await tester.tap(find.text('Add second window').first);
    await tester.pumpAndSettle();

    expect(find.text('Reopens 22:00'), findsOneWidget);
    expect(find.text('Closes 23:00'), findsOneWidget);
  });

  testWidgets('removes the second window again', (tester) async {
    await pumpCard(tester);

    await tester.tap(find.byTooltip('Remove second window'));
    await tester.pumpAndSettle();

    expect(find.text('Reopens 17:00'), findsNothing);
    expect(find.text('Add second window'), findsNWidgets(7));
  });

  testWidgets('saves every window instead of dropping the dinner one', (
    tester,
  ) async {
    await pumpCard(tester);

    await tester.tap(find.text('Add second window').first);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Save'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();

    final saved = verify(
      () => repository.updateOperatingHours(captureAny()),
    ).captured.single as StoreOperatingHours;
    expect(saved['mon'], {
      'open': '11:00',
      'close': '15:00',
      'open2': '17:00',
      'close2': '22:00',
    });
    expect(saved['tue'], {
      'open': '11:00',
      'close': '22:00',
      'open2': '22:00',
      'close2': '23:00',
    });
  });
}
