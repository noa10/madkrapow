import { describe, expect, it, vi } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppearanceProvider } from "@/components/appearance/AppearanceProvider"
import { allNavItems } from "@/lib/admin/nav-items"
import { ALL_STAFF_ROLES, type StaffRole } from "@/lib/auth/roles"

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

function render(role: StaffRole = "admin"): string {
  const items = allNavItems.filter(item => item.roles.includes(role))
  return renderToStaticMarkup(
    React.createElement(AppearanceProvider, null, React.createElement(AdminBottomNav, { navItems: items }))
  )
}

function labels(markup: string): string[] {
  return markup.split(/<[^>]+>/).map((text) => text.trim()).filter(Boolean)
}

describe("AdminBottomNav mobile destinations", () => {
  it.each(ALL_STAFF_ROLES)("renders each allowed href exactly once for %s", (role) => {
    const allowed = allNavItems.filter(item => item.roles.includes(role)).map(item => item.href)
    const hrefs = Array.from(render(role).matchAll(/<a\b[^>]*\bhref="([^"]+)"/g), match => match[1])
    expect(hrefs.sort()).toEqual([...new Set(allowed)].sort())
  })

  it("keeps four direct links and More in the bar with a separate closed dialog", () => {
    navState.pathname = "/admin/orders"
    const [bar, sheet] = render().split("</nav>")
    expect(labels(bar)).toEqual(["Orders", "POS", "Tables", "Kitchen", "More"])
    expect(bar).toContain('aria-haspopup="dialog"')
    expect(bar).not.toContain('data-active="true"')
    expect(sheet).toContain("<dialog")
    expect(sheet).not.toMatch(/<dialog\b[^>]*\sopen\b/)
    expect(sheet).toContain('aria-label="Switch to Dark"')
    expect(sheet).toContain("Personal Settings")
    expect(sheet).not.toContain("<select")
    const renderedLabels = labels(sheet)
    expect(renderedLabels.slice(renderedLabels.indexOf("Overview"))).toEqual([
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
    const [bar, sheet] = render("kitchen").split("</nav>")
    expect(labels(bar)).toEqual(["Kitchen", "More"])
    expect(sheet).toContain("Overview")
    expect(sheet).toContain("Dashboard")
    expect(sheet).toContain("Personal Settings")
    expect(sheet).toContain('aria-label="Switch to Dark"')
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
