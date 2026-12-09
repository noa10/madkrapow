import { describe, expect, it } from "vitest"

import { ADMIN_NAV_GROUP_DEFS, groupNavItems } from "../nav-groups"

const item = (key: string) => ({ key, href: `/${key}`, label: key })

const ALL_KEYS = [
  "dashboard", "orders", "pos", "tables", "kitchen", "printing",
  "menu", "employees", "analytics", "reports", "promos", "settings",
]

describe("groupNavItems", () => {
  it("defines the five approved groups in order", () => {
    expect(ADMIN_NAV_GROUP_DEFS.map((g) => g.label)).toEqual([
      "Overview", "Operations", "Catalog", "Insights", "Admin",
    ])
    expect(ADMIN_NAV_GROUP_DEFS[1].itemKeys).toEqual(
      ["orders", "pos", "tables", "kitchen", "printing"],
    )
  })

  it("assigns all 12 items under the admin role set", () => {
    const groups = groupNavItems(ALL_KEYS.map(item))
    expect(groups.map((g) => g.key)).toEqual(
      ["overview", "operations", "catalog", "insights", "admin"],
    )
    expect(groups.map((g) => g.items.map((i) => i.key))).toEqual([
      ["dashboard"],
      ["orders", "pos", "tables", "kitchen", "printing"],
      ["menu", "promos"],
      ["analytics", "reports"],
      ["employees", "settings"],
    ])
  })

  it("omits groups that have no items after role filtering", () => {
    // kitchen role: dashboard + kitchen only
    const groups = groupNavItems([item("dashboard"), item("kitchen")])
    expect(groups.map((g) => g.label)).toEqual(["Overview", "Operations"])
    expect(groups[1].items.map((i) => i.key)).toEqual(["kitchen"])
  })

  it("keeps unassigned items visible in a trailing More group", () => {
    const groups = groupNavItems([item("dashboard"), item("brand-new-page")])
    expect(groups.map((g) => g.label)).toEqual(["Overview", "More"])
    expect(groups[1].items.map((i) => i.key)).toEqual(["brand-new-page"])
  })

  it("preserves input order within a group", () => {
    const groups = groupNavItems([item("promos"), item("menu")])
    expect(groups[0].items.map((i) => i.key)).toEqual(["promos", "menu"])
  })
})
