import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_api_client.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:madkrapow_merchant/features/orders/providers/admin_order_providers.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

void main() {
  test(
    'badge and list filters agree and counts refresh without a row cap',
    () async {
      final requests = <http.Request>[];
      var count = 203;
      final client = SupabaseClient(
        'http://localhost:54321',
        'test-key',
        httpClient: MockClient((request) async {
          requests.add(request);
          return http.Response(
            request.method == 'HEAD' ? '' : '[]',
            200,
            headers: {'content-range': '*/$count'},
            request: request,
          );
        }),
      );
      addTearDown(client.dispose);
      final container = ProviderContainer(
        overrides: [
          merchantOrderRepositoryProvider.overrideWithValue(
            MerchantOrderRepository(client, MerchantApiClient(client)),
          ),
        ],
      );
      addTearDown(container.dispose);
      const filters = {
        OrderTab.preparing: {
          'status': 'in.("pending","paid","accepted","preparing")',
          'fulfillment_type': 'eq.asap',
        },
        OrderTab.ready: {'status': 'eq.ready', 'fulfillment_type': 'eq.asap'},
        OrderTab.upcoming: {
          'or': '(order_kind.eq.bulk,fulfillment_type.eq.scheduled)',
          'status': 'not.in.(picked_up,delivered,cancelled)',
        },
      };
      for (final entry in filters.entries) {
        container.listen(orderTabCountProvider(entry.key), (_, _) {});
        expect(
          await container.read(orderTabCountProvider(entry.key).future),
          203,
        );
        expect(requests.last.method, 'HEAD');
        expect(requests.last.headers['Prefer'], contains('count=exact'));
        expect(requests.last.url.queryParameters, entry.value);
        await container.read(adminOrdersProvider(entry.key).future);
        expect(requests.last.method, 'GET');
        expect(requests.last.url.queryParameters['limit'], '$orderListLimit');
        final query = Map.of(requests.last.url.queryParameters)
          ..remove('limit')
          ..remove('order')
          ..remove('select');
        expect(query, entry.value);
      }
      count = 0;
      container.invalidate(orderTabCountProvider);
      for (final tab in filters.keys) {
        expect(await container.read(orderTabCountProvider(tab).future), 0);
      }
    },
  );
}
