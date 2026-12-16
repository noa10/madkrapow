import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/settings/data/settings_repository.dart';
import 'package:madkrapow_merchant/features/settings/presentation/widgets/notice_bar_settings_card.dart';
import 'package:madkrapow_merchant/features/settings/providers/settings_providers.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';
import 'package:mocktail/mocktail.dart';

import '../../../../support/appearance_matrix.dart';

class MockSettingsRepository extends Mock implements SettingsRepository {}

const _savedSettings = NoticeSettings(
  enabled: true,
  text: 'Order now for pickup',
  speedSeconds: 24,
  bgColor: '#00B14F',
  textColor: '#FFFFFF',
);

void main() {
  late MockSettingsRepository repository;
  late NoticeSettings stored;

  setUpAll(() {
    registerFallbackValue(NoticeSettings.disabled);
  });

  setUp(() {
    repository = MockSettingsRepository();
    stored = _savedSettings;
    when(
      () => repository.fetchNoticeSettings(),
    ).thenAnswer((_) async => stored);
    when(() => repository.updateNoticeSettings(any(), any())).thenAnswer((
      invocation,
    ) async {
      stored = invocation.positionalArguments[0] as NoticeSettings;
      return const ['notice_text'];
    });
  });

  Future<void> pumpCard(WidgetTester tester) async {
    tester.view.physicalSize = const Size(600, 2200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [settingsRepositoryProvider.overrideWithValue(repository)],
        child: MaterialApp(
          theme: merchantFixtureTheme,
          home: Builder(
            builder: (context) => MediaQuery(
              // Freeze the marquee loop so pumps settle.
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: const Scaffold(
                body: SingleChildScrollView(
                  padding: EdgeInsets.all(16),
                  child: NoticeBarSettingsCard(),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testUITheme('renders the saved settings and preview', (tester) async {
    await pumpCard(tester);

    expect(find.text('Storefront notice bar'), findsOneWidget);
    // One static preview copy plus the message field's editable text.
    expect(find.text('Order now for pickup'), findsNWidgets(2));
    expect(find.byType(NoticeMarquee), findsOneWidget);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('notice-message-field')))
          .controller
          ?.text,
      'Order now for pickup',
    );
  });

  testUITheme('saves only the edited message', (tester) async {
    await pumpCard(tester);

    await tester.enterText(
      find.byKey(const Key('notice-message-field')),
      'Free delivery over RM 30',
    );
    await tester.pumpAndSettle();

    final save = find.widgetWithText(FilledButton, 'Save');
    await tester.ensureVisible(save);
    await tester.tap(save);
    await tester.pumpAndSettle();

    verify(
      () => repository.updateNoticeSettings(
        any(
          that: isA<NoticeSettings>().having(
            (notice) => notice.text,
            'text',
            'Free delivery over RM 30',
          ),
        ),
        _savedSettings,
      ),
    ).called(1);
    expect(find.text('Notice bar saved'), findsOneWidget);
  });

  testUITheme('toggling the switch records the enabled change', (tester) async {
    await pumpCard(tester);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    final save = find.widgetWithText(FilledButton, 'Save');
    await tester.ensureVisible(save);
    await tester.tap(save);
    await tester.pumpAndSettle();

    verify(
      () => repository.updateNoticeSettings(
        any(
          that: isA<NoticeSettings>().having(
            (notice) => notice.enabled,
            'enabled',
            isFalse,
          ),
        ),
        _savedSettings,
      ),
    ).called(1);
  });

  testUITheme('blocks saving a blank message', (tester) async {
    await pumpCard(tester);

    await tester.enterText(find.byKey(const Key('notice-message-field')), '  ');
    await tester.pumpAndSettle();

    final save = find.widgetWithText(FilledButton, 'Save');
    expect(tester.widget<FilledButton>(save).onPressed, isNull);
  });

  testUITheme('picking a preset swatch updates the background draft', (
    tester,
  ) async {
    await pumpCard(tester);

    await tester.tap(find.bySemanticsLabel('Background preset #E23744'));
    await tester.pumpAndSettle();

    expect(
      tester
          .widget<TextField>(
            find.byKey(const Key('notice-background-color-field')),
          )
          .controller
          ?.text,
      '#E23744',
    );
  });
}
