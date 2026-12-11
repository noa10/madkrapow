import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/settings/data/settings_repository.dart';
import 'package:madkrapow_merchant/features/settings/presentation/widgets/operating_hours_format.dart';

const _plain = {'open': '11:00', 'close': '22:00'};
const _split = {
  'open': '11:00',
  'close': '15:00',
  'open2': '17:00',
  'close2': '22:00',
};

StoreOperatingHours _week(Map<String, Map<String, String>?> overrides) {
  return {
    for (final day in storeOperatingDayKeys)
      day: overrides.containsKey(day) ? overrides[day] : _plain,
  };
}

void main() {
  test('formats store times in 12-hour form', () {
    expect(formatStoreTime12h('00:00'), '12:00 AM');
    expect(formatStoreTime12h('11:00'), '11:00 AM');
    expect(formatStoreTime12h('12:00'), '12:00 PM');
    expect(formatStoreTime12h('15:05'), '3:05 PM');
    expect(formatStoreTime12h('22:00'), '10:00 PM');
    expect(formatStoreTime12h('not-a-time'), 'not-a-time');
  });

  test('formats one or two service windows', () {
    expect(
      formatStoreDayHours(_split),
      '11:00 AM – 3:00 PM · 5:00 PM – 10:00 PM',
    );
    expect(formatStoreDayHours(_plain), '11:00 AM – 10:00 PM');
    expect(formatStoreDayHours(null), 'Closed');
    expect(
      formatStoreDayHours({
        'open': '11:00',
        'close': '15:00',
        'open2': '17:00',
        'close2': '14:00',
      }),
      '11:00 AM – 3:00 PM',
    );
  });

  test('groups consecutive days with the same hours', () {
    final groups = groupStoreOperatingHours(
      _week({
        'fri': {
          'open': '11:00',
          'close': '12:30',
          'open2': '17:00',
          'close2': '22:00',
        },
      }),
    );

    expect(groups.map((group) => group.label), [
      'Mon – Thu',
      'Fri',
      'Sat – Sun',
    ]);
    expect(groups[1].hours?['close'], '12:30');
    expect(formatStoreDayRange(const []), '');
    expect(
      formatStoreDayRange(const [
        'mon',
        'tue',
        'wed',
        'thu',
        'fri',
        'sat',
        'sun',
      ]),
      'Every day',
    );
  });

  test('clones without mutating the saved schedule', () {
    final source = <String, Map<String, String>?>{
      'mon': Map<String, String>.from(_plain),
      'tue': null,
    };
    final clone = cloneStoreOperatingHours(source);

    expect(storeOperatingHoursEqual(source, clone), isTrue);
    clone['mon']!['close'] = '23:00';
    expect(source['mon']?['close'], '22:00');
    expect(storeOperatingHoursEqual(source, clone), isFalse);
  });

  test('reports the current and next service windows', () {
    final hours = _week({'mon': _split});
    const clock = StoreWallClock(weekday: DateTime.monday, minutes: 12 * 60);
    final status = storeOpenStatus(hours, clock);

    expect(status.isOpen, isTrue);
    expect(status.current?.close, '15:00');
    expect(status.nextToday?.open, '17:00');
    expect(formatStoreNextOpen(status.nextOpen), 'Opens today at 5:00 PM');

    final evening = storeOpenStatus(
      hours,
      const StoreWallClock(weekday: DateTime.monday, minutes: 23 * 60),
    );
    expect(evening.isOpen, isFalse);
    expect(evening.nextToday, isNull);
    expect(formatStoreNextOpen(evening.nextOpen), 'Opens tomorrow at 11:00 AM');
  });

  test('uses Kuala Lumpur time regardless of the device timezone', () {
    final clock = storeWallClock(DateTime.utc(2026, 12, 10, 1, 30));

    expect(clock.weekday, DateTime.thursday);
    expect(clock.minutes, 9 * 60 + 30);
    expect(storeDayKeyForWeekday(DateTime.monday), 'mon');
    expect(storeDayKeyForWeekday(DateTime.sunday), 'sun');
  });

  test('handles the UTC to Kuala Lumpur midnight boundary', () {
    final beforeMidnight = storeWallClock(DateTime.utc(2026, 12, 9, 15, 59));
    expect(beforeMidnight.weekday, DateTime.wednesday);
    expect(beforeMidnight.minutes, 23 * 60 + 59);

    final afterMidnight = storeWallClock(DateTime.utc(2026, 12, 9, 16, 0));
    expect(afterMidnight.weekday, DateTime.thursday);
    expect(afterMidnight.minutes, 0);
  });

  test('finds the next open day after a closed day', () {
    final hours = _week({'mon': null});
    final next = nextStoreOpen(
      hours,
      const StoreWallClock(weekday: DateTime.monday, minutes: 10 * 60),
    );

    expect(next?.day, 'tue');
    expect(next?.daysAway, 1);
    expect(formatStoreNextOpen(next), 'Opens tomorrow at 11:00 AM');
  });

  test('validates day and week schedules', () {
    expect(validateStoreDayHours(null), isNull);
    expect(
      validateStoreDayHours({'open': '22:00', 'close': '11:00'}),
      'Closing time must be after opening time.',
    );
    expect(
      validateStoreDayHours({
        'open': '11:00',
        'close': '15:00',
        'open2': '14:00',
        'close2': '17:00',
      }),
      'The second period must start after the first one closes.',
    );
    expect(
      validateStoreOperatingHours({
        for (final day in storeOperatingDayKeys) day: null,
      }),
      'Keep at least one open day so customers can order.',
    );
    expect(validateStoreOperatingHours(_week({})), isNull);
  });

  test('suggests a valid second window only when there is room', () {
    expect(storeSecondWindowAfter(_plain['close']!), {
      'open2': '22:00',
      'close2': '23:00',
    });
    expect(storeSecondWindowAfter('23:00'), isNull);
    expect(storeSecondWindowAfter('22:30'), {
      'open2': '22:30',
      'close2': '23:30',
    });
  });
}
