import '../../data/settings_repository.dart';

/// Day keys in display order, matching the web admin and the API payload.
const storeOperatingDayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const storeDayLabels = {
  'mon': 'Monday',
  'tue': 'Tuesday',
  'wed': 'Wednesday',
  'thu': 'Thursday',
  'fri': 'Friday',
  'sat': 'Saturday',
  'sun': 'Sunday',
};

const storeDayShortLabels = {
  'mon': 'Mon',
  'tue': 'Tue',
  'wed': 'Wed',
  'thu': 'Thu',
  'fri': 'Fri',
  'sat': 'Sat',
  'sun': 'Sun',
};

const storeDayLetters = {
  'mon': 'M',
  'tue': 'T',
  'wed': 'W',
  'thu': 'T',
  'fri': 'F',
  'sat': 'S',
  'sun': 'S',
};

const storeDefaultOpen = '11:00';
const storeDefaultClose = '22:00';
const storeUtcOffset = Duration(hours: 8);
const storeLatestFirstCloseMinutes = 23 * 60;
const storeLatestCloseMinutes = 23 * 60 + 59;

final _timePattern = RegExp(r'^(?:[01]\d|2[0-3]):[0-5]\d$');

/// One contiguous service window.
class StoreServiceWindow {
  const StoreServiceWindow({required this.open, required this.close});

  final String open;
  final String close;
}

class StoreWallClock {
  const StoreWallClock({required this.weekday, required this.minutes});

  /// [DateTime.monday] … [DateTime.sunday].
  final int weekday;

  /// Minutes since midnight in Asia/Kuala_Lumpur.
  final int minutes;
}

class StoreNextOpen {
  const StoreNextOpen({
    required this.day,
    required this.daysAway,
    required this.open,
  });

  final String day;
  final int daysAway;
  final String open;
}

class StoreOpenStatus {
  const StoreOpenStatus({
    required this.isOpen,
    required this.todayKey,
    this.current,
    this.nextToday,
    this.nextOpen,
  });

  final bool isOpen;
  final String todayKey;
  final StoreServiceWindow? current;
  final StoreServiceWindow? nextToday;
  final StoreNextOpen? nextOpen;
}

class StoreHoursGroup {
  const StoreHoursGroup({
    required this.days,
    required this.label,
    required this.hours,
  });

  final List<String> days;
  final String label;
  final Map<String, String>? hours;
}

bool isValidStoreTime(String value) => _timePattern.hasMatch(value);

int? storeTimeToMinutes(String value) {
  if (!isValidStoreTime(value)) return null;
  final parts = value.split(':');
  return int.parse(parts[0]) * 60 + int.parse(parts[1]);
}

String storeMinutesToTime(int total) {
  final hour = (total ~/ 60).toString().padLeft(2, '0');
  final minute = (total % 60).toString().padLeft(2, '0');
  return '$hour:$minute';
}

/// "11:00 AM" for a valid `HH:MM`; malformed values are returned unchanged.
String formatStoreTime12h(String value) {
  final minutes = storeTimeToMinutes(value);
  if (minutes == null) return value;

  final hours = minutes ~/ 60;
  final suffix = hours < 12 ? 'AM' : 'PM';
  final displayHour = hours % 12 == 0 ? 12 : hours % 12;
  return '$displayHour:${(minutes % 60).toString().padLeft(2, '0')} $suffix';
}

/// Every usable service window for a day. A malformed second window is
/// ignored so a valid first window still reads as open.
List<StoreServiceWindow> storeDayWindows(Map<String, String>? hours) {
  if (hours == null) return const [];
  final open = hours['open'];
  final close = hours['close'];
  if (open == null || close == null) return const [];
  if (!isValidStoreTime(open) || !isValidStoreTime(close)) return const [];
  if (storeTimeToMinutes(open)! >= storeTimeToMinutes(close)!) return const [];

  final windows = [StoreServiceWindow(open: open, close: close)];
  final open2 = hours['open2'];
  final close2 = hours['close2'];
  if (open2 != null &&
      close2 != null &&
      isValidStoreTime(open2) &&
      isValidStoreTime(close2) &&
      storeTimeToMinutes(open2)! >= storeTimeToMinutes(close)! &&
      storeTimeToMinutes(open2)! < storeTimeToMinutes(close2)!) {
    windows.add(StoreServiceWindow(open: open2, close: close2));
  }
  return windows;
}

/// "11:00 AM – 3:00 PM · 5:00 PM – 10:00 PM", or "Closed".
String formatStoreDayHours(Map<String, String>? hours) {
  final windows = storeDayWindows(hours);
  if (windows.isEmpty) return 'Closed';
  return windows
      .map(
        (window) =>
            '${formatStoreTime12h(window.open)} – '
            '${formatStoreTime12h(window.close)}',
      )
      .join(' · ');
}

String _daySignature(Map<String, String>? hours) {
  final windows = storeDayWindows(hours);
  if (windows.isEmpty) return 'closed';
  return windows.map((window) => '${window.open}-${window.close}').join('|');
}

/// Compares the values that customers actually see, not raw map keys.
bool sameStoreDayHours(Map<String, String>? a, Map<String, String>? b) {
  return _daySignature(a) == _daySignature(b);
}

/// Deep copy so editing a draft never mutates the saved snapshot.
StoreOperatingHours cloneStoreOperatingHours(StoreOperatingHours source) {
  return {
    for (final entry in source.entries)
      entry.key: entry.value == null
          ? null
          : Map<String, String>.from(entry.value!),
  };
}

bool _sameRawDay(Map<String, String>? a, Map<String, String>? b) {
  if (a == null || b == null) return a == b;
  for (final field in const ['open', 'close', 'open2', 'close2']) {
    if (a[field] != b[field]) return false;
  }
  return true;
}

bool storeOperatingHoursEqual(StoreOperatingHours a, StoreOperatingHours b) {
  if (a.length != b.length) return false;
  for (final entry in a.entries) {
    if (!_sameRawDay(entry.value, b[entry.key])) return false;
  }
  return true;
}

/// "Fri", "Mon – Thu", "Sat – Sun" or "Every day".
String formatStoreDayRange(List<String> days) {
  if (days.isEmpty) return '';
  if (days.length == 1) {
    return storeDayShortLabels[days.first] ?? days.first;
  }
  if (days.length == storeOperatingDayKeys.length) return 'Every day';
  final first = storeDayShortLabels[days.first] ?? days.first;
  final last = storeDayShortLabels[days.last] ?? days.last;
  return '$first – $last';
}

/// Collapses consecutive days with identical hours into Grab-style groups.
List<StoreHoursGroup> groupStoreOperatingHours(StoreOperatingHours hours) {
  final groups = <StoreHoursGroup>[];
  var days = <String>[];
  Map<String, String>? groupHours;

  void flush() {
    if (days.isEmpty) return;
    groups.add(
      StoreHoursGroup(
        days: List.unmodifiable(days),
        label: formatStoreDayRange(days),
        hours: groupHours,
      ),
    );
  }

  for (final day in storeOperatingDayKeys) {
    final value = hours[day];
    if (days.isEmpty || sameStoreDayHours(value, groupHours)) {
      days = [...days, day];
      groupHours ??= value;
    } else {
      flush();
      days = [day];
      groupHours = value;
    }
  }
  flush();
  return groups;
}

StoreServiceWindow? storeCurrentWindow(
  Map<String, String>? hours,
  int minutes,
) {
  for (final window in storeDayWindows(hours)) {
    final open = storeTimeToMinutes(window.open)!;
    final close = storeTimeToMinutes(window.close)!;
    if (minutes >= open && minutes < close) return window;
  }
  return null;
}

StoreServiceWindow? storeNextWindowToday(
  Map<String, String>? hours,
  int minutes,
) {
  for (final window in storeDayWindows(hours)) {
    if (storeTimeToMinutes(window.open)! > minutes) return window;
  }
  return null;
}

String storeDayKeyForWeekday(int weekday) {
  final index = (weekday - DateTime.monday) % 7;
  return storeOperatingDayKeys[index];
}

/// Store wall-clock time, independent of the staff device's timezone.
StoreWallClock storeWallClock([DateTime? now]) {
  final store = (now ?? DateTime.now()).toUtc().add(storeUtcOffset);
  return StoreWallClock(
    weekday: store.weekday,
    minutes: store.hour * 60 + store.minute,
  );
}

StoreNextOpen? nextStoreOpen(StoreOperatingHours hours, StoreWallClock now) {
  for (var offset = 0; offset <= 7; offset++) {
    final weekdayIndex = (now.weekday - DateTime.monday + offset) % 7;
    final day = storeOperatingDayKeys[weekdayIndex];
    for (final window in storeDayWindows(hours[day])) {
      final open = storeTimeToMinutes(window.open)!;
      if (offset == 0 && open <= now.minutes) continue;
      return StoreNextOpen(day: day, daysAway: offset, open: window.open);
    }
  }
  return null;
}

String formatStoreNextOpen(StoreNextOpen? next) {
  if (next == null) return 'No upcoming opening';
  final time = formatStoreTime12h(next.open);
  if (next.daysAway == 0) return 'Opens today at $time';
  if (next.daysAway == 1) return 'Opens tomorrow at $time';
  return 'Opens ${storeDayLabels[next.day] ?? next.day} at $time';
}

StoreOpenStatus storeOpenStatus(StoreOperatingHours hours, StoreWallClock now) {
  final todayKey = storeDayKeyForWeekday(now.weekday);
  final today = hours[todayKey];
  final current = storeCurrentWindow(today, now.minutes);
  return StoreOpenStatus(
    isOpen: current != null,
    todayKey: todayKey,
    current: current,
    nextToday: storeNextWindowToday(today, now.minutes),
    nextOpen: nextStoreOpen(hours, now),
  );
}

/// Suggested dinner window after [firstClose], or null when there is no room.
Map<String, String>? storeSecondWindowAfter(String firstClose) {
  final close = storeTimeToMinutes(firstClose);
  if (close == null || close >= storeLatestFirstCloseMinutes) return null;
  final start = close < 17 * 60 ? 17 * 60 : close;
  final end = start + 60 > storeLatestCloseMinutes
      ? storeLatestCloseMinutes
      : start + 60;
  return {
    'open2': storeMinutesToTime(start),
    'close2': storeMinutesToTime(end),
  };
}

/// A day is valid when it is closed, or has one/two non-overlapping windows
/// that finish before midnight.
String? validateStoreDayHours(Map<String, String>? hours) {
  if (hours == null) return null;
  final open = hours['open'];
  final close = hours['close'];
  if (open == null ||
      close == null ||
      !isValidStoreTime(open) ||
      !isValidStoreTime(close)) {
    return 'Enter an opening and closing time.';
  }
  if (storeTimeToMinutes(open)! >= storeTimeToMinutes(close)!) {
    return 'Closing time must be after opening time.';
  }

  final open2 = hours['open2'];
  final close2 = hours['close2'];
  if (open2 != null || close2 != null) {
    if (open2 == null ||
        close2 == null ||
        !isValidStoreTime(open2) ||
        !isValidStoreTime(close2)) {
      return 'Enter both times for the second period.';
    }
    if (storeTimeToMinutes(open2)! < storeTimeToMinutes(close)!) {
      return 'The second period must start after the first one closes.';
    }
    if (storeTimeToMinutes(open2)! >= storeTimeToMinutes(close2)!) {
      return 'The second closing time must be after its opening time.';
    }
  }
  return null;
}

String? validateStoreOperatingHours(StoreOperatingHours hours) {
  final openDays = storeOperatingDayKeys.where((day) => hours[day] != null);
  if (openDays.isEmpty) {
    return 'Keep at least one open day so customers can order.';
  }
  for (final day in openDays) {
    final problem = validateStoreDayHours(hours[day]);
    if (problem != null) {
      return '${storeDayLabels[day] ?? day}: $problem';
    }
  }
  return null;
}
