import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_api_client.dart';
import 'package:madkrapow_merchant/features/pos/data/offline_pos_store.dart';
import 'package:madkrapow_merchant/features/pos/data/pos_repository.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late SupabaseClient client;
  late PosRepository repository;
  late int menuRpcCalls;
  late int junctionQueries;
  late Map<String, dynamic> menuPayload;
  late List<Map<String, dynamic>> junctionRows;

  setUp(() {
    menuRpcCalls = 0;
    junctionQueries = 0;
    junctionRows = [];

    menuPayload = {
      'categories': [
        {'id': 'cat-1', 'name': 'Mains', 'sort_order': 0},
      ],
      'items': [
        {
          'id': 'item-1',
          'name': 'Nasi Goreng',
          'description': 'Fried rice',
          'image_url': 'https://example.test/nasi.jpg',
          'price_cents': 1250,
          'is_available': true,
          'category_id': 'cat-1',
          'sort_order': 1,
        },
        {
          'id': 'item-2',
          'name': 'Sold out',
          'description': null,
          'image_url': null,
          'price_cents': 900,
          'is_available': false,
          'category_id': 'cat-1',
          'sort_order': 2,
        },
      ],
      'junctions': [
        {
          'menu_item_id': 'item-1',
          'modifier_group_id': 'group-1',
          'is_required': true,
        },
      ],
      'groups': [
        {
          'id': 'group-1',
          'name': 'Spice level',
          'min_selections': 1,
          'max_selections': 1,
          'sort_order': 0,
        },
      ],
      'modifiers': [
        {
          'id': 'mod-1',
          'name': 'Extra spicy',
          'price_delta_cents': 0,
          'modifier_group_id': 'group-1',
          'sort_order': 0,
        },
        {
          'id': 'mod-2',
          'name': 'Extra egg',
          'price_delta_cents': 150,
          'modifier_group_id': 'group-1',
          'sort_order': 1,
        },
      ],
    };

    client = SupabaseClient(
      'https://pos-tests.supabase.co',
      'test-anon-key',
      authOptions: const AuthClientOptions(autoRefreshToken: false),
      httpClient: MockClient((request) async {
        final table = request.url.pathSegments.last;
        if (table == 'get_pos_menu') {
          menuRpcCalls++;
          return http.Response(
            jsonEncode(menuPayload),
            200,
            headers: {'content-type': 'application/json'},
            request: request,
          );
        }
        if (table == 'menu_item_modifier_groups') {
          junctionQueries++;
          return http.Response(
            jsonEncode(junctionRows),
            200,
            headers: {'content-type': 'application/json'},
            request: request,
          );
        }
        if (table == 'modifier_groups') {
          return http.Response(
            jsonEncode([
              {
                'id': 'group-1',
                'name': 'Spice level',
                'min_selections': 1,
                'max_selections': 1,
              },
            ]),
            200,
            headers: {'content-type': 'application/json'},
            request: request,
          );
        }
        if (table == 'modifiers') {
          return http.Response(
            jsonEncode(menuPayload['modifiers']),
            200,
            headers: {'content-type': 'application/json'},
            request: request,
          );
        }
        return http.Response(
          '[]',
          200,
          headers: {'content-type': 'application/json'},
          request: request,
        );
      }),
    );
    repository = PosRepository(client, PosApiClient(client));
  });

  tearDown(() => client.dispose());

  test('fetchMenu maps the get_pos_menu payload into POS models', () async {
    final menu = await repository.fetchMenu();

    expect(menu.categories.single.id, 'cat-1');
    expect(menu.categories.single.name, 'Mains');
    expect(menu.categories.single.sortOrder, 0);

    expect(menu.menuItems.map((item) => item.id), ['item-1', 'item-2']);
    final item = menu.menuItems.first;
    expect(item.name, 'Nasi Goreng');
    expect(item.description, 'Fried rice');
    expect(item.imageUrl, 'https://example.test/nasi.jpg');
    expect(item.priceCents, 1250);
    expect(item.isAvailable, isTrue);
    expect(item.categoryId, 'cat-1');
    expect(item.sortOrder, 1);
    expect(menu.menuItems.last.isAvailable, isFalse);

    final group = menu.modifierGroupsByItem['item-1']!.single;
    expect(group.id, 'group-1');
    expect(group.name, 'Spice level');
    expect(group.minSelections, 1);
    expect(group.maxSelections, 1);
    expect(group.isRequired, isTrue);
    expect(group.modifiers.map((modifier) => modifier.id), ['mod-1', 'mod-2']);
    expect(group.modifiers.last.priceDeltaCents, 150);
  });

  test(
    'a cold POS restart can read the complete saved menu without WAN',
    () async {
      final dir = await Directory.systemTemp.createTemp(
        'merchant-menu-fixture-',
      );
      Hive.init(dir.path);
      addTearDown(() async {
        await Hive.close();
        await dir.delete(recursive: true);
      });
      var box = await Hive.openBox<String>('fixture-pos-menu');
      var store = OfflinePosStore('manager-fixture', open: () async => box);

      final warm = PosRepository(
        client,
        PosApiClient(client),
        offlineStore: store,
      );
      final online = await warm.fetchMenu();
      expect(online.completeModifierSnapshot, isTrue);
      expect(online.offlineSnapshot, isFalse);
      await box.close();

      box = await Hive.openBox<String>('fixture-pos-menu');
      store = OfflinePosStore('manager-fixture', open: () async => box);
      final down = SupabaseClient(
        'https://wan-down.example.test',
        'test-anon-key',
        authOptions: const AuthClientOptions(autoRefreshToken: false),
        httpClient: MockClient(
          (_) async => throw const SocketException('network unavailable'),
        ),
      );
      addTearDown(down.dispose);
      final cold = PosRepository(down, PosApiClient(down), offlineStore: store);
      final cached = await cold.fetchMenu();
      expect(cached.offlineSnapshot, isTrue);
      expect(cached.completeModifierSnapshot, isTrue);
      expect(cached.menuItems.first.priceCents, 1250);
      expect(
        cached
            .modifierGroupsByItem['item-1']!
            .single
            .modifiers
            .last
            .priceDeltaCents,
        150,
      );
    },
  );

  test('cached table layout never restores stale guest orders', () async {
    final dir = await Directory.systemTemp.createTemp(
      'merchant-tables-fixture-',
    );
    Hive.init(dir.path);
    addTearDown(() async {
      await Hive.close();
      await dir.delete(recursive: true);
    });
    final box = await Hive.openBox<String>('fixture-pos-tables');
    final store = OfflinePosStore('fixture-owner', open: () async => box);
    await store.writeTables([
      {'id': 'fixture-table', 'label': 'T2', 'seats': 4, 'is_active': true},
    ]);
    final down = SupabaseClient(
      'https://wan-down.example.test',
      'test-anon-key',
      authOptions: const AuthClientOptions(autoRefreshToken: false),
      httpClient: MockClient(
        (_) async => throw const SocketException('network unavailable'),
      ),
    );
    addTearDown(down.dispose);
    final board = await PosRepository(
      down,
      PosApiClient(down),
      offlineStore: store,
    ).fetchBoard();
    expect(board.offlineSnapshot, isTrue);
    expect(board.tables.single.label, 'T2');
    expect(board.openOrders, isEmpty);
    expect(board.unpaidTakeaway, isEmpty);
  });

  test('fetchMenu serves the cached menu within five minutes', () async {
    final first = await repository.fetchMenu();
    final second = await repository.fetchMenu();

    expect(identical(first, second), isTrue);
    expect(menuRpcCalls, 1);
  });

  test('fetchMenu forceRefresh bypasses the cached menu', () async {
    await repository.fetchMenu();
    menuPayload = {
      ...menuPayload,
      'categories': [
        {'id': 'cat-2', 'name': 'Drinks', 'sort_order': 0},
      ],
      'items': const [],
      'junctions': const [],
      'groups': const [],
      'modifiers': const [],
    };

    final refreshed = await repository.fetchMenu(forceRefresh: true);

    expect(menuRpcCalls, 2);
    expect(refreshed.categories.single.id, 'cat-2');
  });

  test(
    'invalidateMenuCache forces the next fetch to hit the RPC again',
    () async {
      await repository.fetchMenu();
      repository.invalidateMenuCache();
      await repository.fetchMenu();

      expect(menuRpcCalls, 2);
    },
  );

  test('invalidateMenuCache clears the no-modifier shortlist', () async {
    expect(await repository.fetchModifierGroupsForItem('item-2'), isEmpty);
    expect(junctionQueries, 1);

    junctionRows = [
      {
        'menu_item_id': 'item-2',
        'modifier_group_id': 'group-1',
        'is_required': false,
      },
    ];
    expect(await repository.fetchModifierGroupsForItem('item-2'), isEmpty);
    expect(junctionQueries, 1);

    repository.invalidateMenuCache();
    final groups = await repository.fetchModifierGroupsForItem('item-2');

    expect(junctionQueries, 2);
    expect(groups!.single.id, 'group-1');
  });
}
