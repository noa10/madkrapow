import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/menu/data/menu_repository.dart';
import 'package:madkrapow_mobile/features/menu/presentation/menu_catalog_filter.dart';
import 'package:madkrapow_mobile/generated/tables/categories.dart';
import 'package:madkrapow_mobile/generated/tables/menu_items.dart';

CategoriesRow _category(String id, String name) {
  return CategoriesRow.fromJson({
    'id': id,
    'name': name,
    'description': 'Category description',
    'sort_order': 0,
    'is_active': true,
  });
}

MenuItemsRow _item({
  required String id,
  required String categoryId,
  required String name,
  String? description,
  bool isAvailable = true,
}) {
  return MenuItemsRow.fromJson({
    'id': id,
    'category_id': categoryId,
    'name': name,
    'description': description,
    'price_cents': 1250,
    'is_available': isAvailable,
    'sort_order': 0,
    'spice_level': 0,
    'ingredients': const <String>[],
  });
}

MenuItemWithModifiers _withModifiers(MenuItemsRow item) {
  return MenuItemWithModifiers(item: item, hasModifiers: false);
}

CategoryWithMenuItems _withItems(
  CategoriesRow category,
  List<MenuItemWithModifiers> items,
) {
  return CategoryWithMenuItems(category: category, menuItems: items);
}

void main() {
  final mains = _category('mains', 'Mains');
  final drinks = _category('drinks', 'Drinks');

  group('buildMenuCatalogViewData', () {
    test('browse keeps every item and drops empty categories', () {
      final categories = [
        _withItems(mains, [
          _withModifiers(
            _item(
              id: 'signature-1',
              categoryId: 'mains',
              name: 'Signature One',
            ),
          ),
          _withModifiers(
            _item(id: 'regular-1', categoryId: 'mains', name: 'Regular One'),
          ),
        ]),
        _withItems(drinks, const []),
      ];

      final result = buildMenuCatalogViewData(categories, '');

      expect(result.isSearching, isFalse);
      expect(result.categories, hasLength(1));
      expect(result.categories.single.category.id, 'mains');
      expect(result.categories.single.menuItems.map((item) => item.item.id), [
        'signature-1',
        'regular-1',
      ]);
    });

    test('search matches name and description case-insensitively', () {
      final categories = [
        _withItems(mains, [
          _withModifiers(
            _item(
              id: 'kra-pao',
              categoryId: 'mains',
              name: 'Pad Kra Pao',
              description: 'Holy basil and chilli',
            ),
          ),
          _withModifiers(
            _item(
              id: 'fried-rice',
              categoryId: 'mains',
              name: 'Fried Rice',
              description: 'Wok-fired with egg',
            ),
          ),
        ]),
        _withItems(drinks, [
          _withModifiers(
            _item(
              id: 'thai-tea',
              categoryId: 'drinks',
              name: 'Thai Tea',
              description: 'Sweet and cold',
            ),
          ),
        ]),
      ];

      final byName = buildMenuCatalogViewData(categories, '  KRA  ');
      expect(byName.isSearching, isTrue);
      expect(byName.categories, hasLength(1));
      expect(byName.categories.single.menuItems.single.item.id, 'kra-pao');

      final byDescription = buildMenuCatalogViewData(categories, 'wok-fired');
      expect(byDescription.categories, hasLength(1));
      expect(
        byDescription.categories.single.menuItems.single.item.id,
        'fried-rice',
      );
    });

    test('search drops empty categories and returns empty for no matches', () {
      final categories = [
        _withItems(mains, [
          _withModifiers(
            _item(
              id: 'signature-1',
              categoryId: 'mains',
              name: 'Signature One',
            ),
          ),
        ]),
        _withItems(drinks, [
          _withModifiers(
            _item(id: 'thai-tea', categoryId: 'drinks', name: 'Thai Tea'),
          ),
        ]),
      ];

      final result = buildMenuCatalogViewData(categories, 'signature');

      expect(result.categories, hasLength(1));
      expect(result.categories.single.category.id, 'mains');
      expect(result.categories.single.menuItems.single.item.id, 'signature-1');

      final empty = buildMenuCatalogViewData(categories, 'pizza');
      expect(empty.isSearching, isTrue);
      expect(empty.isEmpty, isTrue);
    });

    test('browse with only empty categories is empty', () {
      final result = buildMenuCatalogViewData([
        _withItems(mains, const []),
        _withItems(drinks, const []),
      ], '');

      expect(result.isSearching, isFalse);
      expect(result.categories, isEmpty);
      expect(result.isEmpty, isTrue);
    });
  });
}
