/**
 * Pure menu search helpers.
 *
 * The catalog renders a sticky search field, so the filtering rule lives here
 * (and is unit tested) instead of inside the component's render body.
 */

export interface SearchableMenuItem {
  name: string
  description?: string | null
}

export interface SearchableCategory<TItem extends SearchableMenuItem> {
  menu_items: TItem[]
}

export function normalizeMenuQuery(query: string): string {
  return query.trim().toLowerCase()
}

/**
 * Matches the item name or description. An empty query matches everything so
 * callers can use the same predicate while the search field is pristine.
 */
export function menuItemMatchesQuery(item: SearchableMenuItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true
  const haystack = `${item.name} ${item.description ?? ''}`.toLowerCase()
  return haystack.includes(normalizedQuery)
}

/**
 * Filters categories down to their matching items and drops empty categories.
 * Categories whose items all match keep their original object identity so
 * memoized children do not re-render while typing a query that still matches
 * everything.
 */
export function filterMenuCategories<
  TItem extends SearchableMenuItem,
  TCategory extends SearchableCategory<TItem>,
>(categories: readonly TCategory[], query: string): TCategory[] {
  const normalizedQuery = normalizeMenuQuery(query)
  if (!normalizedQuery) return categories.slice()

  const filtered: TCategory[] = []
  for (const category of categories) {
    const matches = category.menu_items.filter((item) =>
      menuItemMatchesQuery(item, normalizedQuery)
    )
    if (matches.length === 0) continue
    if (matches.length === category.menu_items.length) {
      filtered.push(category)
      continue
    }
    filtered.push({ ...category, menu_items: matches } as TCategory)
  }
  return filtered
}

/** Total number of matching items, used for the live result announcement. */
export function countMenuItems<TItem extends SearchableMenuItem>(
  categories: readonly SearchableCategory<TItem>[]
): number {
  return categories.reduce((total, category) => total + category.menu_items.length, 0)
}
