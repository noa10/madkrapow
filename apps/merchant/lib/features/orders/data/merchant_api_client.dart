import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../config/env.dart';
import '../../../core/utils/api_url_resolver.dart';
import '../../../core/utils/auth_exceptions.dart';

// ignore_for_file: use_null_aware_elements

/// HTTP client for the web app's admin API routes.
/// All calls require a Supabase auth token in the Authorization header.
/// Mirrors CheckoutRepository's Bearer token pattern.
class MerchantApiClient {
  MerchantApiClient(this._supabase, {http.Client? httpClient})
      : _http = httpClient ?? http.Client();

  final SupabaseClient _supabase;
  final http.Client _http;

  static const requestTimeout = Duration(seconds: 10);
  static const _tokenRefreshWindow = Duration(seconds: 30);

  String get _baseUrl => resolveApiUrl(AppEnv.webApiUrl);

  bool _isNearExpiry(Session session) {
    final expiresAt = session.expiresAt;
    if (expiresAt == null) return false;
    final nowSeconds = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    return expiresAt - nowSeconds <= _tokenRefreshWindow.inSeconds;
  }

  /// Returns a usable access token. The cached session is reused while its
  /// token is present and not near expiry; a refresh only happens when there
  /// is no session or the token is about to expire.
  Future<String> _accessToken({bool forceRefresh = false}) async {
    if (!forceRefresh) {
      final session = _supabase.auth.currentSession;
      if (session != null &&
          session.accessToken.isNotEmpty &&
          !_isNearExpiry(session)) {
        return session.accessToken;
      }
    }

    try {
      final response =
          await _supabase.auth.refreshSession().timeout(requestTimeout);
      final token = response.session?.accessToken ??
          _supabase.auth.currentSession?.accessToken;
      if (token == null || token.isEmpty) {
        throw const AuthRequiredException(
          'Session expired. Please sign in again.',
        );
      }
      return token;
    } on AuthRequiredException {
      rethrow;
    } catch (_) {
      throw const AuthRequiredException(
        'Session expired. Please sign in again.',
      );
    }
  }

  Map<String, String> _headers(String token) => {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $token',
      };

  /// Runs a request with the cached token, refreshing once and retrying once
  /// when the server answers 401. Every attempt is bounded by [requestTimeout].
  Future<http.Response> _send(
    Future<http.Response> Function(Map<String, String> headers) request,
  ) async {
    final token = await _accessToken();
    var response = await request(_headers(token)).timeout(requestTimeout);

    if (response.statusCode == 401) {
      final refreshedToken = await _accessToken(forceRefresh: true);
      response =
          await request(_headers(refreshedToken)).timeout(requestTimeout);
    }

    return response;
  }

  /// Generic POST request to an admin API endpoint.
  /// POST /api/admin/{path}
  Future<Map<String, dynamic>> post(
    String path, [
    Map<String, dynamic>? body,
  ]) async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api$path'),
        headers: headers,
        body: body != null ? jsonEncode(body) : null,
      ),
    );

    return _handleResponse(response) as Map<String, dynamic>;
  }

  /// Generic PATCH request to an admin API endpoint.
  /// PATCH /api/admin/{path}
  Future<Map<String, dynamic>> patch(
    String path, [
    Map<String, dynamic>? body,
  ]) async {
    final response = await _send(
      (headers) => _http.patch(
        Uri.parse('$_baseUrl/api$path'),
        headers: headers,
        body: body != null ? jsonEncode(body) : null,
      ),
    );

    return _handleResponse(response) as Map<String, dynamic>;
  }

  /// Test HubboPOS connection via the web API.
  /// POST /api/admin/hubbopos/test-connection
  Future<void> testHubboPosConnection() async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/hubbopos/test-connection'),
        headers: headers,
      ),
    );

    _handleResponse(response);
  }

  /// Trigger a full HubboPOS sync via the web API.
  /// POST /api/admin/hubbopos/sync
  Future<void> syncHubboPos() async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/hubbopos/sync'),
        headers: headers,
      ),
    );

    _handleResponse(response);
  }

  /// Advance an order's status via the web API.
  /// POST /api/admin/orders/:id/status
  Future<void> updateOrderStatus(
    String orderId,
    String newStatus, {
    String? requestId,
  }) async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/orders/$orderId/status'),
        headers: headers,
        body: jsonEncode({
          'status': newStatus,
          'request_id': requestId ?? _generateRequestId(),
        }),
      ),
    );

    _handleResponse(response);
  }

  /// Advance a delivered counter take-away's kitchen progress via the web API.
  /// POST /api/admin/orders/:id/kitchen-status
  Future<void> updateKitchenStatus(String orderId, String newStatus) async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/orders/$orderId/kitchen-status'),
        headers: headers,
        body: jsonEncode({'status': newStatus}),
      ),
    );

    _handleResponse(response);
  }

  /// Approve or reject a bulk order via the web API.
  /// POST /api/admin/orders/:id/approve
  Future<ApproveResult> approveOrder({
    required String orderId,
    required String action,
    int? approvedTotalCents,
    String? reviewNotes,
  }) async {
    final body = <String, dynamic>{
      'action': action,
      if (reviewNotes != null) 'review_notes': reviewNotes,
    };
    if (action == 'approve' && approvedTotalCents != null) {
      body['approved_total_cents'] = approvedTotalCents;
    }

    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/orders/$orderId/approve'),
        headers: headers,
        body: jsonEncode(body),
      ),
    );

    final responseBody = _handleResponse(response) as Map<String, dynamic>;
    return ApproveResult(
      success: responseBody['success'] as bool,
      checkoutUrl: responseBody['checkoutUrl'] as String?,
      message: responseBody['message'] as String? ?? '',
    );
  }

  /// Cancel an order (set status to 'cancelled').
  /// This uses the status route since the server enforces valid transitions.
  Future<void> cancelOrder(String orderId) async {
    final response = await _send(
      (headers) => _http.post(
        Uri.parse('$_baseUrl/api/admin/orders/$orderId/status'),
        headers: headers,
        body: jsonEncode({
          'status': 'cancelled',
          'request_id': _generateRequestId(),
        }),
      ),
    );

    _handleResponse(response);
  }

  /// Generic GET request to an admin API endpoint.
  /// GET /api/admin/{path}
  Future<Map<String, dynamic>> get(
    String path, [
    Map<String, String> queryParams = const {},
  ]) async {
    final uri = Uri.parse('$_baseUrl/api$path').replace(
      queryParameters: queryParams.isNotEmpty ? queryParams : null,
    );

    final response = await _send(
      (headers) => _http.get(uri, headers: headers),
    );

    return _handleResponse(response) as Map<String, dynamic>;
  }

  String _generateRequestId() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    String hex(int byte) => byte.toRadixString(16).padLeft(2, '0');
    final chars = bytes.map(hex).join();
    return '${chars.substring(0, 8)}-${chars.substring(8, 12)}-'
        '${chars.substring(12, 16)}-${chars.substring(16, 20)}-'
        '${chars.substring(20)}';
  }

  /// Handle common response patterns (auth errors, error extraction).
  dynamic _handleResponse(http.Response response) {
    if (response.statusCode == 401) {
      throw const AuthRequiredException(
        'Your session has expired. Please sign in again.',
      );
    }

    if (response.statusCode == 403) {
      throw const AuthRequiredException(
        'Access denied — admin role required.',
      );
    }

    dynamic body;
    try {
      body = jsonDecode(response.body);
    } on FormatException {
      throw Exception(
        'Server returned invalid response (${response.statusCode})',
      );
    }

    if (response.statusCode >= 400) {
      final message = body is Map && body['error'] is String
          ? body['error'] as String
          : 'Request failed (${response.statusCode})';
      throw Exception(message);
    }

    return body;
  }
}

class ApproveResult {
  final bool success;
  final String? checkoutUrl;
  final String message;

  ApproveResult({
    required this.success,
    this.checkoutUrl,
    required this.message,
  });
}
