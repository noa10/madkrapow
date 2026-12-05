import { describe, expect, it } from 'vitest'
import {
  countMenuItems,
  filterMenuCategories,
  menuItemMatchesQuery,
  normalizeMenuQuery,
} from '@/lib/menu/search'

type Item = { id: string; name: string; description: string | null }
type Category = { id: string; name: string; menu_items: Item[] }

function item(id: string, name: string, description: string | null = null): Item {
  return { id, name, description }
}

function category(id: string, items: Item[]): Category {
  return { id, name: `Category ${id}`, menu_items: items }
}

describe('normalizeMenuQuery', () => {
  it('trims and lowercases the query', () => {
    expect(normalizeMenuQuery('  Pad Kra  ')).toBe('pad kra')
  })
})

describe('menuItemMatchesQuery', () => {
  const padKraPao = item('1', 'Pad Kra Pao', 'Wok-fired basil chicken')

  it('matches everything when the query is empty', () => {
    expect(menuItemMatchesQuery(padKraPao, '')).toBe(true)
  })

  it('matches the name case-insensitively', () => {
    expect(menuItemMatchesQuery(padKraPao, 'kra pao')).toBe(true)
  })

  it('matches the description', () => {
    expect(menuItemMatchesQuery(padKraPao, 'basil')).toBe(true)
  })

  it('treats a null description as empty', () => {
    expect(menuItemMatchesQuery(item('2', 'Thai Tea'), 'tea')).toBe(true)
    expect(menuItemMatchesQuery(item('2', 'Thai Tea'), 'basil')).toBe(false)
  })
})

describe('filterMenuCategories', () => {
  const categories: Category[] = [
    category('rice', [item('1', 'Pad Kra Pao'), item('2', 'Basil Fried Rice')]),
    category('drinks', [item('3', 'Thai Tea'), item('4', 'Lemon Soda')]),
  ]

  it('returns a copy of every category for an empty query', () => {
    const result = filterMenuCategories(categories, '   ')
    expect(result).toEqual(categories)
    expect(result).not.toBe(categories)
  })

  it('keeps matching items and drops empty categories', () => {
    const result = filterMenuCategories(categories, 'basil')
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe('rice')
    expect(result[0].menu_items.map((entry) => entry.id)).toEqual(['2'])
  })

  it('preserves category identity when every item matches', () => {
    const result = filterMenuCategories(categories, 'a')
    expect(result[0]).toBe(categories[0])
  })

  it('returns a narrowed copy when only some items match', () => {
    const result = filterMenuCategories(categories, 'thai')
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe('drinks')
    expect(result[0].menu_items.map((entry) => entry.id)).toEqual(['3'])
    expect(result[0]).not.toBe(categories[1])
    expect(categories[1].menu_items).toHaveLength(2)
  })

  it('returns an empty list when nothing matches', () => {
    expect(filterMenuCategories(categories, 'sushi')).toEqual([])
  })
})

describe('countMenuItems', () => {
  it('counts items across categories', () => {
    expect(
      countMenuItems([
        category('a', [item('1', 'One')]),
        category('b', [item('2', 'Two'), item('3', 'Three')]),
      ])
    ).toBe(3)
  })
})
