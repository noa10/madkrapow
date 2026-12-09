// Operating hours model — mirrors the JSONB structure in store_settings.operating_hours.
//
// Example:
// { "mon": {"open": "11:00", "close": "15:00", "open2": "17:00", "close2": "22:00"},
//   "sun": {"open": "11:00", "close": "22:00"} }
//
// Opening hours are always evaluated in the store's timezone (Asia/Kuala_Lumpur,
// UTC+8), never the device's local time. A device in another timezone must still
// see the store close at 22:00 KL, not 22:00 wherever the phone happens to be.

/// One day of opening hours: one window, or two when the kitchen closes
/// between lunch and dinner.
class DayHours {
  const DayHours({
    required this.open,
    required this.close,
    this.open2,
    this.close2,
  });

  final String open;
  final String close;

  /// Second window, set only when the store closes and reopens the same day.
  final String? open2;
  final String? close2;

  bool get isSplit => open2 != null && close2 != null;

  @override
  bool operator ==(Object other) =>
      other is DayHours &&
      other.open == open &&
      other.close == close &&
      other.open2 == open2 &&
      other.close2 == close2;

  @override
  int get hashCode => Object.hash(open, close, open2, close2);
}

typedef OperatingHours = Map<String, DayHours>;

const _dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const _timePattern = r'^([01]\d|2[0-3]):([0-5]\d)$';

/// The store's wall clock is fixed to UTC+8 (Malaysia has no DST).
const _storeUtcOffset = Duration(hours: 8);

/// Returns "now" as a store wall-clock time (UTC+8 encoded in a UTC DateTime).
DateTime _storeNow([DateTime? now]) {
  final instant = now ?? DateTime.now();
  return instant.toUtc().add(_storeUtcOffset);
}

/// Parses operating hours from a Map (Supabase JSONB).
/// Days with null or malformed entries are skipped; a malformed second window
/// is dropped rather than closing an otherwise open day.
OperatingHours parseOperatingHours(Map<String, dynamic> json) {
  final hours = <String, DayHours>{};
  for (final entry in json.entries) {
    final value = entry.value;
    if (value is! Map) continue;
    final open = value['open'];
    final close = value['close'];
    if (open is! String || close is! String) continue;

    final open2 = value['open2'];
    final close2 = value['close2'];
    final split = open2 is String &&
        close2 is String &&
        (tryParseTimeToMinutes(open2) ?? -1) >= (tryParseTimeToMinutes(close) ?? -1) &&
        _isValidWindow(open2, close2);

    hours[entry.key] = DayHours(
      open: open,
      close: close,
      open2: split ? open2 : null,
      close2: split ? close2 : null,
    );
  }
  return hours;
}

/// Returns the day key for the given store [dateTime] (e.g. "mon", "tue").
String _dayKey(DateTime dateTime) {
  return _dayKeys[dateTime.weekday - 1]; // weekday is 1=Mon..7=Sun
}

/// Checks if the store is currently open based on [operatingHours].
/// Missing days and null hours mean closed.
bool isStoreOpen(OperatingHours operatingHours, [DateTime? now]) {
  return _isOpenAtStoreTime(operatingHours, _storeNow(now));
}

/// Open check for a time already converted to store wall-clock time.
bool _isOpenAtStoreTime(OperatingHours operatingHours, DateTime storeNow) {
  final windows = _windows(operatingHours[_dayKey(storeNow)]);
  if (windows.isEmpty) return false;

  final currentMinutes = storeNow.hour * 60 + storeNow.minute;
  return windows
      .any((window) => currentMinutes >= window.start && currentMinutes < window.end);
}

/// Returns a human-readable label for the next opening time.
/// Returns null if the store is currently open.
String? formatNextOpenTime(OperatingHours operatingHours, [DateTime? now]) {
  final storeNow = _storeNow(now);
  if (_isOpenAtStoreTime(operatingHours, storeNow)) return null;

  final currentMinutes = storeNow.hour * 60 + storeNow.minute;

  // A split day can reopen later today (the lunch -> dinner break).
  for (final window in _windows(operatingHours[_dayKey(storeNow)])) {
    if (window.start > currentMinutes) {
      return 'Opens today at ${_formatMinutes(window.start)}';
    }
  }

  // Check upcoming days
  for (int i = 1; i <= 7; i++) {
    final futureDate = storeNow.add(Duration(days: i));
    final futureKey = _dayKey(futureDate);
    final windows = _windows(operatingHours[futureKey]);
    if (windows.isEmpty) continue;
    final dayLabel = i == 1 ? 'tomorrow' : _dayFullName(futureKey);
    return 'Opens $dayLabel at ${_formatMinutes(windows.first.start)}';
  }

  return 'Currently closed';
}

/// Returns today's opening windows as "11:00 - 15:00, 17:00 - 22:00",
/// or null when closed today.
String? formatTodayHours(OperatingHours operatingHours, [DateTime? now]) {
  final windows = _windows(operatingHours[_dayKey(_storeNow(now))]);
  if (windows.isEmpty) return null;
  return windows
      .map((window) =>
          '${_formatMinutes(window.start)} - ${_formatMinutes(window.end)}')
      .join(', ');
}

typedef _Window = ({int start, int end});

/// Usable windows for a day, in order. A malformed first window closes the
/// day; a malformed or overlapping second window is ignored.
List<_Window> _windows(DayHours? hours) {
  if (hours == null) return const [];

  final windows = <_Window>[];
  final open = tryParseTimeToMinutes(hours.open);
  final close = tryParseTimeToMinutes(hours.close);
  if (open == null || close == null || open >= close) return const [];
  windows.add((start: open, end: close));

  if (hours.isSplit) {
    final open2 = tryParseTimeToMinutes(hours.open2!);
    final close2 = tryParseTimeToMinutes(hours.close2!);
    if (open2 != null &&
        close2 != null &&
        open2 >= close &&
        open2 < close2) {
      windows.add((start: open2, end: close2));
    }
  }

  return windows;
}

/// Parses "HH:MM" into minutes since midnight, or null when malformed.
int? tryParseTimeToMinutes(String time) {
  final match = RegExp(_timePattern).firstMatch(time);
  if (match == null) return null;
  return int.parse(match.group(1)!) * 60 + int.parse(match.group(2)!);
}

bool _isValidWindow(String open, String close) {
  final openMinutes = tryParseTimeToMinutes(open);
  final closeMinutes = tryParseTimeToMinutes(close);
  return openMinutes != null &&
      closeMinutes != null &&
      openMinutes < closeMinutes;
}

String _formatMinutes(int total) {
  String pad(int value) => value.toString().padLeft(2, '0');
  return '${pad(total ~/ 60)}:${pad(total % 60)}';
}

String _dayFullName(String key) {
  return const {
    'mon': 'Monday',
    'tue': 'Tuesday',
    'wed': 'Wednesday',
    'thu': 'Thursday',
    'fri': 'Friday',
    'sat': 'Saturday',
    'sun': 'Sunday',
  }[key]!;
}
