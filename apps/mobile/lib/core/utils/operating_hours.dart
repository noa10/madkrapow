// Operating hours model — mirrors the JSONB structure in store_settings.operating_hours.
//
// Example:
// { "mon": {"open": "11:00", "close": "22:00"}, "tue": {...}, ... }
//
// Opening hours are always evaluated in the store's timezone (Asia/Kuala_Lumpur,
// UTC+8), never the device's local time. A device in another timezone must still
// see the store close at 22:00 KL, not 22:00 wherever the phone happens to be.

typedef DayHours = ({String open, String close});
typedef OperatingHours = Map<String, DayHours>;

const _dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/// The store's wall clock is fixed to UTC+8 (Malaysia has no DST).
const _storeUtcOffset = Duration(hours: 8);

/// Returns "now" as a store wall-clock time (UTC+8 encoded in a UTC DateTime).
DateTime _storeNow([DateTime? now]) {
  final instant = now ?? DateTime.now();
  return instant.toUtc().add(_storeUtcOffset);
}

/// Parses operating hours from a Map (Supabase JSONB).
/// Days with null or malformed entries are skipped.
OperatingHours parseOperatingHours(Map<String, dynamic> json) {
  final hours = <String, DayHours>{};
  for (final entry in json.entries) {
    final value = entry.value;
    if (value is! Map) continue;
    final open = value['open'];
    final close = value['close'];
    if (open is! String || close is! String) continue;
    hours[entry.key] = (open: open, close: close);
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
  final dayKey = _dayKey(storeNow);
  final hours = operatingHours[dayKey];
  if (hours == null) return false;

  final currentMinutes = storeNow.hour * 60 + storeNow.minute;
  final openMinutes = _parseTimeToMinutes(hours.open);
  final closeMinutes = _parseTimeToMinutes(hours.close);

  return currentMinutes >= openMinutes && currentMinutes < closeMinutes;
}

/// Returns a human-readable label for the next opening time.
/// Returns null if the store is currently open.
String? formatNextOpenTime(OperatingHours operatingHours, [DateTime? now]) {
  final storeNow = _storeNow(now);
  if (_isOpenAtStoreTime(operatingHours, storeNow)) return null;

  final todayKey = _dayKey(storeNow);
  final todayHours = operatingHours[todayKey];
  if (todayHours != null) {
    final openMinutes = _parseTimeToMinutes(todayHours.open);
    final currentMinutes = storeNow.hour * 60 + storeNow.minute;
    if (currentMinutes < openMinutes) {
      return 'Opens today at ${todayHours.open}';
    }
  }

  // Check upcoming days
  for (int i = 1; i <= 7; i++) {
    final futureDate = storeNow.add(Duration(days: i));
    final futureKey = _dayKey(futureDate);
    final futureHours = operatingHours[futureKey];
    if (futureHours != null) {
      final dayLabel = i == 1 ? 'tomorrow' : _dayFullName(futureKey);
      return 'Opens $dayLabel at ${futureHours.open}';
    }
  }

  return 'Currently closed';
}

/// Returns today's opening window as "11:00 - 22:00", or null when closed today.
String? formatTodayHours(OperatingHours operatingHours, [DateTime? now]) {
  final storeNow = _storeNow(now);
  final todayHours = operatingHours[_dayKey(storeNow)];
  if (todayHours == null) return null;
  return '${todayHours.open} - ${todayHours.close}';
}

int _parseTimeToMinutes(String time) {
  final parts = time.split(':');
  return int.parse(parts[0]) * 60 + int.parse(parts[1]);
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
