import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

/// Provides the Supabase client instance via Riverpod.
final supabaseProvider = Provider<SupabaseClient>((ref) {
  return Supabase.instance.client;
});

/// Stream of auth state changes.
final authStateProvider = StreamProvider<AuthState>((ref) {
  return Supabase.instance.client.auth.onAuthStateChange;
});

/// Current authenticated user, or null.
///
/// Falls back to `auth.currentUser`, which gotrue populates synchronously from
/// the persisted session during Supabase.initialize — before runApp. The
/// stream's initialSession replay takes at least one event-loop turn to land,
/// so the FIRST read of this provider can happen before the stream has any
/// value; without the fallback that first read is null and the router bounces
/// the user to the sign-in screen as if the app had logged them out.
final currentUserProvider = Provider<User?>((ref) {
  final authState = ref.watch(authStateProvider);
  final streamUser = authState.value?.session?.user;
  if (streamUser != null) return streamUser;
  // Supabase.instance asserts (and throws AssertionError) when initialize()
  // has not run — only unit tests construct providers without it; production
  // main() always initializes before runApp. Anything else is a real error.
  try {
    return Supabase.instance.client.auth.currentUser;
  } on AssertionError {
    return null;
  }
});

/// Whether the user is currently authenticated.
final isAuthenticatedProvider = Provider<bool>((ref) {
  return ref.watch(currentUserProvider) != null;
});

/// Whether the authenticated user's email is verified.
final isEmailVerifiedProvider = Provider<bool>((ref) {
  final user = ref.watch(currentUserProvider);
  if (user == null) return false;
  return user.emailConfirmedAt != null;
});

/// A Listenable that notifies when auth state changes.
/// Used by GoRouter.refreshListenable to re-evaluate redirects.
///
/// Listens to Riverpod's [authStateProvider] instead of the raw Supabase stream
/// so that GoRouter's redirect callback always reads up-to-date provider state.
class AuthStateListenable extends ChangeNotifier {
  AuthStateListenable();

  /// Public wrapper for [notifyListeners] so external code can trigger updates.
  void refresh() => notifyListeners();
}

/// Provides the AuthStateListenable for GoRouter refreshListenable.
final authStateListenableProvider = Provider<AuthStateListenable>((ref) {
  final listenable = AuthStateListenable();
  ref.listen<AsyncValue<AuthState>>(authStateProvider, (_, _) {
    listenable.refresh();
  });
  return listenable;
});
