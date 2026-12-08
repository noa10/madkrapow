import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

void main() {
  group('NoticeSettings.fromRow', () {
    test('reads a complete store_branding row', () {
      final notice = NoticeSettings.fromRow(const {
        'notice_enabled': true,
        'notice_text': 'Free delivery over RM 30',
        'notice_speed_seconds': 12,
        'notice_bg_color': '#E23744',
        'notice_text_color': '#ffffff',
      });

      expect(notice.enabled, isTrue);
      expect(notice.isShown, isTrue);
      expect(notice.text, 'Free delivery over RM 30');
      expect(notice.speedSeconds, 12);
      expect(notice.bgColor, '#E23744');
      expect(notice.textColor, '#FFFFFF');
    });

    test('falls back to the defaults when the notice columns are missing', () {
      final notice = NoticeSettings.fromRow(const {'store_name': 'Mad Krapow'});

      expect(notice.enabled, isFalse);
      expect(notice.isShown, isFalse);
      expect(notice.text, NoticeSettings.defaultText);
      expect(notice.speedSeconds, NoticeSettings.defaultSpeedSeconds);
      expect(notice.bgColor, '#00B14F');
      expect(notice.textColor, '#FFFFFF');
    });

    test('treats a null row as disabled', () {
      expect(NoticeSettings.fromRow(null), NoticeSettings.disabled);
    });

    test('is not shown when enabled but text is blank', () {
      final notice = NoticeSettings.fromRow(const {
        'notice_enabled': true,
        'notice_text': '   ',
      });

      expect(notice.enabled, isFalse);
      expect(notice.isShown, isFalse);
    });

    test('clamps the speed into the supported range', () {
      expect(
        NoticeSettings.fromRow(const {'notice_speed_seconds': 1}).speedSeconds,
        NoticeSettings.minSpeedSeconds,
      );
      expect(
        NoticeSettings.fromRow(const {
          'notice_speed_seconds': 999,
        }).speedSeconds,
        NoticeSettings.maxSpeedSeconds,
      );
      expect(
        NoticeSettings.fromRow(const {
          'notice_speed_seconds': 'fast',
        }).speedSeconds,
        NoticeSettings.defaultSpeedSeconds,
      );
      expect(
        NoticeSettings.fromRow(const {
          'notice_speed_seconds': 24.6,
        }).speedSeconds,
        25,
      );
    });

    test('truncates over-long copy without splitting a surrogate pair', () {
      final emoji = '🍜';
      final copy = 'x' * (NoticeSettings.maxTextLength - 1) + emoji;
      final notice = NoticeSettings.fromRow({'notice_text': copy});

      expect(
        notice.text.length,
        lessThanOrEqualTo(NoticeSettings.maxTextLength),
      );
      // A lone trailing high surrogate would mean the emoji was cut in half.
      final last = notice.text.codeUnitAt(notice.text.length - 1);
      expect(last >= 0xD800 && last <= 0xDBFF, isFalse);
    });

    test('expands short hex colors and ignores invalid ones', () {
      final expanded = NoticeSettings.fromRow(const {
        'notice_bg_color': '#0b4',
      });
      expect(expanded.bgColor, '#00BB44');

      final invalid = NoticeSettings.fromRow(const {
        'notice_text_color': 'green',
      });
      expect(invalid.textColor, '#FFFFFF');
    });
  });

  group('diffColumns', () {
    test('returns only the columns that changed', () {
      const saved = NoticeSettings(
        enabled: true,
        text: 'Order now',
        speedSeconds: 24,
        bgColor: '#00B14F',
        textColor: '#FFFFFF',
      );
      final current = saved.copyWith(text: 'Order now — free delivery');

      expect(current.diffColumns(saved), {
        'notice_text': 'Order now — free delivery',
      });
    });

    test('returns an empty map when nothing changed', () {
      const saved = NoticeSettings.disabled;
      expect(saved.copyWith().diffColumns(saved), isEmpty);
    });

    test('compares colors case-insensitively', () {
      const saved = NoticeSettings(
        enabled: true,
        text: 'Order now',
        speedSeconds: 24,
        bgColor: '#00B14F',
        textColor: '#FFFFFF',
      );
      expect(saved.copyWith(bgColor: '#00b14f').diffColumns(saved), isEmpty);
    });
  });

  test('toColumns round-trips through fromRow', () {
    const notice = NoticeSettings(
      enabled: true,
      text: 'Cooked to order',
      speedSeconds: 30,
      bgColor: '#1A1A1A',
      textColor: '#FFE066',
    );

    expect(NoticeSettings.fromRow(notice.toColumns()), notice);
  });
}
