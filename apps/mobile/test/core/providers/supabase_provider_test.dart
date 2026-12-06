import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'package:madkrapow_mobile/core/providers/supabase_provider.dart';

/// Regression test for the "app looks auto-logged-out on cold start" bug
/// (Trello BbbWIJz7 / PR #602), mobile-app counterpart of the merchant test.
///
/// The stream's initialSession replay takes at least one event-loop turn to
/// land, so the first read of currentUserProvider can happen while the stream
/// is still loading. It must fall back to the synchronously-restored
/// `auth.currentUser`, not just the auth stream.
void main() {
  test(
    'currentUserProvider sees restored session even while stream is still loading',
    () async {
      final localStorage = SharedPreferencesLocalStorage(
        persistSessionKey: 'test-auth-token',
      );

      // Valid (far-future expiry) session: recoverSession will not touch the
      // network and will emit no post-runApp auth event.
      const sessionJson =
          '{"access_token":"test-access-token","refresh_token":"test-refresh-token",'
          '"token_type":"bearer","expires_in":3600,"expires_at":4102444800,'
          '"user":{"id":"test-user-id","aud":"authenticated",'
          '"app_metadata":{"role":"customer"},"user_metadata":{},'
          '"email":"admin@example.com","created_at":"2026-01-01T00:00:00Z"}}';
      // Supabase.initialize calls initialize() on the localStorage itself;
      // seeding the mock SharedPreferences it reads from is enough.
      SharedPreferences.setMockInitialValues({
        'test-auth-token': sessionJson,
      });

      await Supabase.initialize(
        url: 'https://test-ref.supabase.co',
        anonKey: 'test-anon-key',
        authOptions: FlutterAuthClientOptions(
          localStorage: localStorage,
        ),
      );
      addTearDown(() async {
        try {
          await Supabase.instance.dispose();
        } catch (_) {}
      });

      // Sanity: the client restored the session synchronously during
      // initialize, and the auth stream has not emitted anything yet.
      expect(Supabase.instance.client.auth.currentUser?.id, 'test-user-id');

      final container = ProviderContainer();
      addTearDown(container.dispose);

      // Precondition: the stream really is still loading on first read.
      expect(
        container.read(authStateProvider),
        isA<AsyncLoading<AuthState>>(),
      );

      expect(container.read(currentUserProvider)?.id, 'test-user-id');
      expect(container.read(isAuthenticatedProvider), isTrue);
    },
  );
}
