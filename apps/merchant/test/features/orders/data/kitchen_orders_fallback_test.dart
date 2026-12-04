import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_api_client.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

Map<String, dynamic> _orderJson() => {
  'id': 'o1',
  'order_number': 'MK-1',
  'subtotal_cents': 1000,
  'total_cents': 1000,
  'status': 'paid',
  'created_at': '2026-11-28T12:00:00Z',
  'source': 'counter',
  'delivery_type': 'self_pickup',
};

http.Response _unknownColumnError() => http.Response(
  jsonEncode({
    'code': 'PGRST204',
    'message':
        "Could not find the 'kitchen_status' column of 'orders' in the "
        'schema cache',
    'details': null,
    'hint': null,
  }),
  400,
);

void main() {
  late List<http.Request> requests;

  MerchantOrderRepository repositoryReturning(List<http.Response> responses) {
    requests = [];
    final client = MockClient((request) async {
      requests.add(request);
      final index = requests.length - 1;
      final response =
          responses[index < responses.length ? index : responses.length - 1];
      // Postgrest reads `response.request`, so the mock must echo it back.
      return http.Response.bytes(
        response.bodyBytes,
        response.statusCode,
        request: request,
        headers: response.headers,
      );
    });
    final supabase = SupabaseClient(
      'http://localhost:54321',
      'test-key',
      httpClient: client,
    );
    return MerchantOrderRepository(supabase, MerchantApiClient(supabase));
  }

  test(
    'retries without the kitchen_status clause when the column is unknown',
    () async {
      final repository = repositoryReturning([
        _unknownColumnError(),
        http.Response(jsonEncode([_orderJson()]), 200),
      ]);

      final orders = await repository.fetchKitchenOrders();

      expect(requests, hasLength(2));
      expect(
        requests.first.url.queryParameters['or'],
        '(${MerchantOrderRepository.kitchenQueueOrFilter})',
      );
      expect(
        requests.last.url.queryParameters['or'],
        '(${MerchantOrderRepository.kitchenBaseOrFilter})',
      );
      expect(orders.single.id, 'o1');
    },
  );

  test(
    'recognises an undefined-column message without a PostgREST code',
    () async {
      final repository = repositoryReturning([
        http.Response(
          jsonEncode({
            'message': 'column orders.kitchen_status does not exist',
          }),
          400,
        ),
        http.Response(jsonEncode([_orderJson()]), 200),
      ]);

      final orders = await repository.fetchKitchenOrders();

      expect(requests, hasLength(2));
      expect(orders, hasLength(1));
    },
  );

  test(
    'keeps the normal query when the kitchen_status column exists',
    () async {
      final repository = repositoryReturning([
        http.Response(jsonEncode([_orderJson()]), 200),
      ]);

      final orders = await repository.fetchKitchenOrders();

      expect(requests, hasLength(1));
      expect(
        requests.single.url.queryParameters['or'],
        '(${MerchantOrderRepository.kitchenQueueOrFilter})',
      );
      expect(orders.single.id, 'o1');
    },
  );

  test('rethrows unrelated query failures without retrying', () async {
    final repository = repositoryReturning([
      http.Response(
        jsonEncode({'code': 'PGRST100', 'message': 'unexpected failure'}),
        500,
      ),
    ]);

    await expectLater(
      repository.fetchKitchenOrders(),
      throwsA(isA<PostgrestException>()),
    );
    expect(requests, hasLength(1));
  });
}
