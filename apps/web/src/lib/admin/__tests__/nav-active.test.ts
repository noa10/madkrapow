import { describe, expect, it } from "vitest"
import { findActiveNavItem } from "../nav-active"

const navItems = [
  { key: "dashboard", href: "/admin" },
  { key: "orders", href: "/admin/orders" },
  { key: "pos", href: "/pos" },
  { key: "analytics", href: "/admin/analytics" },
  { key: "reports", href: "/admin/analytics/reports" },
  { key: "employees", href: "/admin/employees" },
]

describe("findActiveNavItem", () => {
  it("marks only the dashboard on the admin index", () => {
    expect(findActiveNavItem("/admin", navItems)?.key).toBe("dashboard")
  })

  it("does not keep Dashboard active on a child route", () => {
    expect(findActiveNavItem("/admin/orders", navItems)?.key).toBe("orders")
  })

  it("picks the longest matching href for nested sections", () => {
    expect(findActiveNavItem("/admin/analytics/reports", navItems)?.key).toBe(
      "reports"
    )
  })

  it("matches a section on its own path", () => {
    expect(findActiveNavItem("/admin/analytics", navItems)?.key).toBe("analytics")
  })

  it("matches child pages to their owning section", () => {
    expect(findActiveNavItem("/admin/employees/new", navItems)?.key).toBe(
      "employees"
    )
    expect(findActiveNavItem("/pos/tables", navItems)?.key).toBe("pos")
  })

  it("returns undefined when no nav item owns the route", () => {
    expect(findActiveNavItem("/admin/unknown", navItems)).toBeUndefined()
    expect(findActiveNavItem(null, navItems)).toBeUndefined()
  })
})
