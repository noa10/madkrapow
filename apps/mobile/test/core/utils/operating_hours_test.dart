import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/core/utils/operating_hours.dart';

void main() {
  const hours = {
    'mon': (open: '11:00', close: '22:00'),
    'tue': (open: '11:00', close: '22:00'),
    'wed': (open: '11:00', close: '22:00'),
    'thu': (open: '11:00', close: '22:00'),
    'fri': (open: '11:00', close: '23:00'),
    'sat': (open: '11:00', close: '23:00'),
    'sun': (open: '11:00', close: '22:00'),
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
        'mon': (open: '11:00', close: '22:00'),
      };
      // Wednesday 11:00 Kuala Lumpur.
      expect(
        isStoreOpen(mondayOnly, DateTime.utc(2026, 12, 9, 3)),
        isFalse,
      );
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
  });

  test('formatTodayHours returns the current window', () {
    expect(
      formatTodayHours(hours, DateTime.utc(2026, 12, 9, 3)),
      '11:00 - 22:00',
    );
  });
}
