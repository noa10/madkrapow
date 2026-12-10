import '../data/menu_repository.dart';

/// The menu layout after search.
class MenuCatalogViewData {
  const MenuCatalogViewData({
    required this.isSearching,
    required this.categories,
  });

  /// Whether the current query is non-empty.
  final bool isSearching;

  /// Categories that still have at least one visible item.
  final List<CategoryWithMenuItems> categories;

  /// Whether there is anything to render in the catalog.
  bool get isEmpty => categories.isEmpty;
}

/// Builds the browse/search view model for the home menu.
///
/// Mirrors `apps/web/src/components/menu/MenuCatalogView.tsx`:
/// - Browse mode keeps every item in its category.
/// - Search matches item name and description, case-insensitively.
/// - Empty categories are dropped from both modes.
MenuCatalogViewData buildMenuCatalogViewData(
  List<CategoryWithMenuItems> categories,
  String query,
) {
  final normalizedQuery = query.trim().toLowerCase();

  if (normalizedQuery.isNotEmpty) {
    final matches = <CategoryWithMenuItems>[];
    for (final category in categories) {
      final items = category.menuItems
          .where((item) => _searchHaystack(item).contains(normalizedQuery))
          .toList(growable: false);
      if (items.isNotEmpty) {
        matches.add(
          CategoryWithMenuItems(category: category.category, menuItems: items),
        );
      }
    }

    return MenuCatalogViewData(
      isSearching: true,
      categories: List<CategoryWithMenuItems>.unmodifiable(matches),
    );
  }

  final browse = <CategoryWithMenuItems>[];
  for (final category in categories) {
    if (category.menuItems.isNotEmpty) browse.add(category);
  }

  return MenuCatalogViewData(
    isSearching: false,
    categories: List<CategoryWithMenuItems>.unmodifiable(browse),
  );
}

String _searchHaystack(MenuItemWithModifiers item) {
  final description = item.item.description ?? '';
  return '${item.item.name} $description'.toLowerCase();
}
