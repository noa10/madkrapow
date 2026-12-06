import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:madkrapow_merchant/features/menu/data/menu_api_client.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

void main() {
  test(
    'modifier group update sends maximum, minimum and explicit null description',
    () async {
      Map<String, dynamic>? sent;
      final client = MenuApiClient(
        SupabaseClient('https://example.supabase.co', 'test-key'),
        httpClient: MockClient((request) async {
          sent = jsonDecode(request.body) as Map<String, dynamic>;
          return http.Response(
            jsonEncode({
              'data': {
                'id': 'g',
                'name': 'Sides',
                'description': null,
                'min_selections': 1,
                'max_selections': 3,
                'sort_order': 2,
              },
            }),
            200,
          );
        }),
      ).withTestHeaders({'Content-Type': 'application/json'});
      await client.updateModifierGroup(
        'g',
        name: 'Sides',
        hasDescription: true,
        minSelections: 1,
        maxSelections: 3,
        sortOrder: 2,
      );
      expect(sent, {
        'name': 'Sides',
        'description': null,
        'min_selections': 1,
        'max_selections': 3,
        'sort_order': 2,
      });
    },
  );

  test('availability-only update sends only is_available', () async {
    http.Request? captured;
    final client = MenuApiClient(
      SupabaseClient('https://example.supabase.co', 'test-key'),
      httpClient: MockClient((request) async {
        captured = request;
        return http.Response(
          jsonEncode({
            'data': {'id': 'i', 'is_available': false},
          }),
          200,
        );
      }),
    ).withTestHeaders({'Content-Type': 'application/json'});

    await client.updateMenuItem('i', isAvailable: false);

    expect(captured!.method, 'PATCH');
    expect(captured!.url.path, '/api/admin/menu/items/i');
    expect(jsonDecode(captured!.body), {'is_available': false});
  });
}
