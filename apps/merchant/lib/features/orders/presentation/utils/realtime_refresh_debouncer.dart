import 'dart:async';

/// Coalesces a burst of realtime events into a single refresh.
///
/// Leading-edge window: the first event opens a [window] timer and events that
/// arrive while it is pending are dropped. That bounds the delay between an
/// event and its refresh at [window]. A trailing debounce — restarting the
/// timer on every event — would postpone the refresh indefinitely under a
/// steady stream, and this feed fires for every order row that changes
/// anywhere, not just for the merchant's own orders.
class RealtimeRefreshDebouncer {
  RealtimeRefreshDebouncer({
    required this.window,
    required this.onRefresh,
  });

  final Duration window;
  final void Function() onRefresh;

  Timer? _timer;

  /// Whether a refresh is already scheduled.
  bool get isPending => _timer?.isActive ?? false;

  /// Request a refresh. No-op while one is already pending.
  void schedule() {
    if (isPending) return;
    _timer = Timer(window, onRefresh);
  }

  /// Cancels a pending refresh; nothing fires after this.
  void dispose() {
    _timer?.cancel();
    _timer = null;
  }
}
