import { describe, expect, it, vi } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  BarChart3,
  ClipboardList,
  FileBarChart2,
  LayoutDashboard,
  Users,
} from "lucide-react"
import type { StaffRole } from "@/lib/auth/roles"

const navState = vi.hoisted(() => ({ pathname: "/admin/orders" }))

vi.mock("next/navigation", () => ({ usePathname: () => navState.pathname }))
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string
    children: React.ReactNode
  }) => React.createElement("a", { href, ...rest }, children),
}))

const { AdminBottomNav } = await import("../AdminBottomNav")

interface TestNavItem {
  key: string
  href: string
  label: string
  icon: React.ElementType
  roles: StaffRole[]
}

const navItems: TestNavItem[] = [
  { key: "dashboard", href: "/admin", label: "Dashboard", icon: LayoutDashboard, roles: ["admin"] },
  { key: "orders", href: "/admin/orders", label: "Orders", icon: ClipboardList, roles: ["admin"] },
  { key: "pos", href: "/pos", label: "POS", icon: ClipboardList, roles: ["admin"] },
  { key: "tables", href: "/admin/tables", label: "Tables", icon: ClipboardList, roles: ["admin"] },
  { key: "kitchen", href: "/admin/kitchen", label: "Kitchen", icon: ClipboardList, roles: ["admin"] },
  { key: "printing", href: "/admin/printing", label: "Printing", icon: ClipboardList, roles: ["admin"] },
  { key: "menu", href: "/admin/menu", label: "Menu", icon: ClipboardList, roles: ["admin"] },
  { key: "analytics", href: "/admin/analytics", label: "Analytics", icon: BarChart3, roles: ["admin"] },
  { key: "reports", href: "/admin/analytics/reports", label: "Reports", icon: FileBarChart2, roles: ["admin"] },
  { key: "employees", href: "/admin/employees", label: "Employees", icon: Users, roles: ["admin"] },
  { key: "promos", href: "/admin/promos", label: "Promos", icon: ClipboardList, roles: ["admin"] },
  { key: "settings", href: "/admin/settings", label: "Settings", icon: ClipboardList, roles: ["admin"] },
]

function render(items = navItems): string {
  return renderToStaticMarkup(
    React.createElement(AdminBottomNav, { navItems: items })
  )
}

function labels(markup: string): string[] {
  return markup.split(/<[^>]+>/).map((text) => text.trim()).filter(Boolean)
}

describe("AdminBottomNav mobile destinations", () => {
  it("keeps four direct links and More in the bar with a separate closed dialog", () => {
    navState.pathname = "/admin/orders"
    const [bar, sheet] = render().split("</nav>")
    expect(labels(bar)).toEqual(["Orders", "POS", "Tables", "Kitchen", "More"])
    expect(bar).toContain('aria-haspopup="dialog"')
    expect(bar).not.toContain('data-active="true"')
    expect(sheet).toContain("<dialog")
    expect(sheet).not.toMatch(/<dialog\b[^>]*\sopen\b/)
    expect(labels(sheet).filter((label) => !["More", "Close"].includes(label))).toEqual([
      "Overview", "Dashboard", "Analytics", "Reports",
      "Management", "Menu", "Employees", "Promotions",
      "Configuration", "Printing", "Settings",
    ])
  })

  it("indicates More while retaining a single current route inside the sheet", () => {
    navState.pathname = "/admin/analytics/reports"
    const [bar, sheet] = render().split("</nav>")
    expect(bar).toMatch(/<button\b[^>]*data-active="true"/)
    expect(activeHrefs(bar)).toEqual([])
    expect(activeHrefs(sheet)).toEqual(["/admin/analytics/reports"])
  })

  it("omits inaccessible destinations and empty groups for kitchen staff", () => {
    navState.pathname = "/admin/kitchen"
    const [bar, sheet] = render(navItems.filter(({ key }) =>
      ["dashboard", "kitchen"].includes(key)
    )).split("</nav>")
    expect(labels(bar)).toEqual(["Kitchen", "More"])
    expect(sheet).toContain("Overview")
    expect(sheet).toContain("Dashboard")
    expect(sheet).not.toMatch(/Management|Configuration|Analytics|Reports/)
    expect(sheet.match(/href="[^"]+"/g)).toEqual(['href="/admin"'])
  })
})

function activeHrefs(html: string): string[] {
  return Array.from(html.matchAll(/<a\b[^>]*>/g), ([tag]) => tag)
    .filter((tag) => tag.includes('aria-current="page"'))
    .map((tag) => tag.match(/href="([^"]*)"/)?.[1] ?? "")
}

describe("AdminBottomNav active route", () => {
  it("marks only the most specific item active on a nested admin route", () => {
    navState.pathname = "/admin/orders"
    expect(activeHrefs(render())).toEqual(["/admin/orders"])
  })

  it("prefers the nested reports route over analytics", () => {
    navState.pathname = "/admin/analytics/reports"
    expect(activeHrefs(render())).toEqual(["/admin/analytics/reports"])
  })

  it("keeps the dashboard active on the admin index", () => {
    navState.pathname = "/admin"
    expect(activeHrefs(render())).toEqual(["/admin"])
  })

  it("matches child pages to their owning section", () => {
    navState.pathname = "/admin/employees/new"
    expect(activeHrefs(render())).toEqual(["/admin/employees"])
  })
})
