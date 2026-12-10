export interface NavGroupDefinition {
  key: string
  label: string
  itemKeys: readonly string[]
}

export const ADMIN_NAV_GROUP_DEFS: ReadonlyArray<NavGroupDefinition> = [
  { key: "overview", label: "Overview", itemKeys: ["dashboard"] },
  { key: "operations", label: "Operations", itemKeys: ["orders", "pos", "tables", "kitchen", "printing"] },
  { key: "catalog", label: "Catalog", itemKeys: ["menu", "promos"] },
  { key: "insights", label: "Insights", itemKeys: ["analytics", "reports"] },
  { key: "admin", label: "Admin", itemKeys: ["employees", "settings"] },
]

export interface NavGroup<T extends { key: string }> {
  key: string
  label: string
  items: T[]
}

/**
 * Assign already-role-filtered nav items to the ordered group definitions.
 * Items keep their incoming order inside a group; empty groups are dropped.
 * Any item whose key is not in a definition lands in a trailing "More" group
 * so a newly added nav item can never disappear from the sidebar.
 */
export function groupNavItems<T extends { key: string }>(items: T[]): NavGroup<T>[] {
  const assigned = new Set(ADMIN_NAV_GROUP_DEFS.flatMap((def) => def.itemKeys))
  const groups: NavGroup<T>[] = ADMIN_NAV_GROUP_DEFS.map((def) => ({
    key: def.key,
    label: def.label,
    items: items.filter((item) => def.itemKeys.includes(item.key)),
  })).filter((group) => group.items.length > 0)

  const unassigned = items.filter((item) => !assigned.has(item.key))
  if (unassigned.length > 0) {
    groups.push({ key: "more", label: "More", items: unassigned })
  }
  return groups
}
