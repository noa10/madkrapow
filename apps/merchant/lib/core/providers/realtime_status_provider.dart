import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'supabase_provider.dart';

/// Connection state of the app's realtime socket.
enum RealtimeConnectionStatus { connecting, connected, disconnected }

/// Tracks the Supabase realtime socket so screens can show a live/reconnecting
/// indicator. The 30-second polling fallback keeps working regardless; this
/// only tells staff whether the fast path is currently available.
class RealtimeConnectionNotifier extends Notifier<RealtimeConnectionStatus> {
  @override
  RealtimeConnectionStatus build() {
    final SupabaseClient client;
    try {
      client = ref.watch(supabaseProvider);
    } on Object {
      // Widget tests pump these screens without initializing Supabase. Report
      // the fallback state instead of failing the whole screen.
      return RealtimeConnectionStatus.disconnected;
    }
    final realtime = client.realtime;
    realtime.onOpen(() => state = RealtimeConnectionStatus.connected);
    realtime.onClose((_) => state = RealtimeConnectionStatus.disconnected);
    realtime.onError((_) => state = RealtimeConnectionStatus.disconnected);
    return realtime.isConnected
        ? RealtimeConnectionStatus.connected
        : RealtimeConnectionStatus.connecting;
  }
}

final realtimeConnectionStatusProvider =
    NotifierProvider<RealtimeConnectionNotifier, RealtimeConnectionStatus>(
  RealtimeConnectionNotifier.new,
);
