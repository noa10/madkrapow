import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_api_client.dart';
import 'package:madkrapow_merchant/features/orders/data/merchant_order_repository.dart';
import 'package:mocktail/mocktail.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class _MockSupabaseClient extends Mock implements SupabaseClient {}

class _MockMerchantApiClient extends Mock implements MerchantApiClient {}

class _MockRealtimeChannel extends Mock implements RealtimeChannel {}

void main() {
  setUpAll(() {
    registerFallbackValue(PostgresChangeEvent.all);
    registerFallbackValue((PostgresChangePayload _) {});
  });

  test('each order subscription gets its own realtime topic', () {
    final client = _MockSupabaseClient();
    final topics = <String>[];

    when(() => client.channel(any())).thenAnswer((invocation) {
      topics.add(invocation.positionalArguments.single as String);
      final channel = _MockRealtimeChannel();
      when(
        () => channel.onPostgresChanges(
          event: any(named: 'event'),
          schema: any(named: 'schema'),
          table: any(named: 'table'),
          filter: any(named: 'filter'),
          callback: any(named: 'callback'),
        ),
      ).thenReturn(channel);
      when(() => channel.subscribe()).thenReturn(channel);
      return channel;
    });

    final repository = MerchantOrderRepository(client, _MockMerchantApiClient());

    repository.subscribeToNewOrders(onNewOrder: () {});
    repository.subscribeToNewOrders(onNewOrder: () {});
    repository.subscribeToOrder('order-1', onUpdate: () {});
    repository.subscribeToOrder('order-1', onUpdate: () {});

    expect(topics, hasLength(4));
    expect(topics.toSet(), hasLength(4));
    expect(topics[0], startsWith('admin-orders:'));
    expect(topics[2], startsWith('order:order-1:'));
  });
}
