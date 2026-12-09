import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/core/utils/operating_hours.dart';

void main() {
  const hours = {
    'mon': DayHours(open: '11:00', close: '22:00'),
    'tue': DayHours(open: '11:00', close: '22:00'),
    'wed': DayHours(open: '11:00', close: '22:00'),
    'thu': DayHours(open: '11:00', close: '22:00'),
    'fri': DayHours(open: '11:00', close: '23:00'),
    'sat': DayHours(open: '11:00', close: '23:00'),
    'sun': DayHours(open: '11:00', close: '22:00'),
  };

  group('isStoreOpen', () {
    test('reads Kuala Lumpur time, not device time', () {
      // Wednesday 2026-12-09 03:00 UTC = 11:00 in Kuala Lumpur.
      expect(
        isStoreOpen(hours, DateTime.utc(2026, 12, 9, 3)),
        isTrue,
      );
      // Wednesday 2026-12-09 14:00 UTC = 22:00 in Kuala Lumpur.
      expect(
        isStoreOpen(hours, DateTime.utc(2026, 12, 9, 14)),
        isFalse,
      );
    });

    test('treats a missing day as closed', () {
      final mondayOnly = {
        'mon': DayHours(open: '11:00', close: '22:00'),
      };
      // Wednesday 11:00 Kuala Lumpur.
      expect(
        isStoreOpen(mondayOnly, DateTime.utc(2026, 12, 9, 3)),
        isFalse,
      );
    });

    test('honours a split day, including the break between windows', () {
      const split = {
        'wed': DayHours(
          open: '11:00',
          close: '15:00',
          open2: '17:00',
          close2: '22:00',
        ),
      };

      // 12:00 KL — lunch service.
      expect(isStoreOpen(split, DateTime.utc(2026, 12, 9, 4)), isTrue);
      // 16:00 KL — kitchen closed between lunch and dinner.
      expect(isStoreOpen(split, DateTime.utc(2026, 12, 9, 8)), isFalse);
      // 18:00 KL — dinner service.
      expect(isStoreOpen(split, DateTime.utc(2026, 12, 9, 10)), isTrue);
      // 22:00 KL — closed.
      expect(isStoreOpen(split, DateTime.utc(2026, 12, 9, 14)), isFalse);
    });
  });

  group('formatNextOpenTime', () {
    test('returns null while the store is open', () {
      expect(
        formatNextOpenTime(hours, DateTime.utc(2026, 12, 9, 3)),
        isNull,
      );
    });

    test('labels today, tomorrow and later openings', () {
      // Wednesday 2026-12-09 02:00 UTC = 10:00 Kuala Lumpur.
      expect(
        formatNextOpenTime(hours, DateTime.utc(2026, 12, 9, 2)),
        'Opens today at 11:00',
      );
      // Wednesday 22:00 Kuala Lumpur = 14:00 UTC.
      expect(
        formatNextOpenTime(hours, DateTime.utc(2026, 12, 9, 14)),
        'Opens tomorrow at 11:00',
      );
    });

    test('points at the dinner window during the lunch break', () {
      const split = {
        'wed': DayHours(
          open: '11:00',
          close: '15:00',
          open2: '17:00',
          close2: '22:00',
        ),
      };
      // Wednesday 16:00 Kuala Lumpur = 08:00 UTC.
      expect(
        formatNextOpenTime(split, DateTime.utc(2026, 12, 9, 8)),
        'Opens today at 17:00',
      );
    });
  });

  test('formatTodayHours returns the current window', () {
    expect(
      formatTodayHours(hours, DateTime.utc(2026, 12, 9, 3)),
      '11:00 - 22:00',
    );
  });

  test('formatTodayHours lists both windows of a split day', () {
    const split = {
      'wed': DayHours(
        open: '11:00',
        close: '15:00',
        open2: '17:00',
        close2: '22:00',
      ),
    };
    expect(
      formatTodayHours(split, DateTime.utc(2026, 12, 9, 3)),
      '11:00 - 15:00, 17:00 - 22:00',
    );
  });

  group('parseOperatingHours', () {
    test('keeps a valid second window', () {
      final parsed = parseOperatingHours({
        'wed': {
          'open': '11:00',
          'close': '15:00',
          'open2': '17:00',
          'close2': '22:00',
        },
      });
      expect(parsed['wed']?.isSplit, isTrue);
      expect(parsed['wed']?.open2, '17:00');
      expect(parsed['wed']?.close2, '22:00');
    });

    test('drops a malformed second window without closing the day', () {
      final parsed = parseOperatingHours({
        // Overlaps the first window.
        'wed': {
          'open': '11:00',
          'close': '15:00',
          'open2': '14:00',
          'close2': '18:00',
        },
        // Closes before it opens.
        'thu': {
          'open': '11:00',
          'close': '22:00',
          'open2': '20:00',
          'close2': '19:00',
        },
      });
      expect(parsed['wed']?.isSplit, isFalse);
      expect(parsed['wed']?.open, '11:00');
      expect(parsed['thu']?.isSplit, isFalse);
    });
  });
}
