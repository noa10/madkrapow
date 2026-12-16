import { describe, expect, it, vi } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppearanceProvider } from "@/components/appearance/AppearanceProvider"
import { LayoutDashboard, UtensilsCrossed, BadgePercent, BarChart3, FileBarChart2, Users, Settings } from "lucide-react"

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/analytics/reports" }))
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}))

const { AdminSidebar } = await import("../AdminSidebar")

const navItems = [
  { key: "dashboard", href: "/admin", label: "Dashboard", icon: LayoutDashboard },
  { key: "menu", href: "/admin/menu", label: "Menu", icon: UtensilsCrossed },
  { key: "analytics", href: "/admin/analytics", label: "Analytics", icon: BarChart3 },
  { key: "reports", href: "/admin/analytics/reports", label: "Reports", icon: FileBarChart2 },
  { key: "promos", href: "/admin/promos", label: "Promos", icon: BadgePercent },
  { key: "employees", href: "/admin/employees", label: "Employees", icon: Users },
  { key: "settings", href: "/admin/settings", label: "Settings", icon: Settings },
]

function render(collapsed = false): string {
  return renderToStaticMarkup(
    React.createElement(AppearanceProvider, null,
      React.createElement(AdminSidebar, {
        mobileOpen: false,
        onMobileClose: () => {},
        navItems,
        collapsed,
        onToggleCollapsed: () => {},
      }),
    ),
  )
}

describe("AdminSidebar grouping", () => {
  it("renders group labels in order and omits empty groups", () => {
    const html = render()
    expect(html).toContain("Overview")
    expect(html).toContain("Catalog")
    expect(html).toContain("Insights")
    expect(html).toContain("Admin")
    expect(html).not.toContain(">Operations<") // no orders/pos/... items passed
  })

  // Slice the opening <a ...> tag that owns this href, so neighbouring links
  // in the same group cannot leak their active class into the assertion.
  function linkTag(html: string, href: string): string {
    const idx = html.indexOf(`href="${href}"`)
    expect(idx).toBeGreaterThan(-1)
    return html.slice(idx, html.indexOf(">", idx) + 1)
  }

  it("marks only the longest matching href active", () => {
    const html = render()
    expect(linkTag(html, "/admin/analytics/reports")).toContain("bg-primary/10")
    expect(linkTag(html, "/admin/analytics/reports")).toContain("dark:bg-gold/15")
    expect(linkTag(html, "/admin/analytics")).not.toContain("bg-gold/15")
    expect(linkTag(html, "/admin/menu")).not.toContain("bg-gold/15")
  })

  it("makes the nav scrollable so grouped headings cannot clip the footer", () => {
    const html = render()
    const navTag = html.slice(html.indexOf("<nav"), html.indexOf(">", html.indexOf("<nav")) + 1)
    expect(navTag).toContain("overflow-y-auto")
    expect(navTag).toContain("min-h-0")
    // The footer must not shrink away when the nav is long.
    expect(html).toContain("shrink-0 flex-col gap-1 border-t border-border p-4")
  })

  it("exposes each section as a labeled group for assistive tech", () => {
    const html = render()
    expect(html.match(/role="group"/g)?.length).toBe(4)
    for (const label of ["Overview", "Catalog", "Insights", "Admin"]) {
      expect(html).toContain(`aria-label="${label}"`)
    }
  })

  it.each([false, true])("keeps a named shortcut and Personal Settings when collapsed is %s", (collapsed) => {
    const html = render(collapsed)
    expect(html).toContain('aria-label="Switch to Dark"')
    expect(html).toContain("Personal Settings")
    expect(html).not.toContain("<select")
  })

  it("hides group labels on collapsed desktop but keeps them for the mobile drawer", () => {
    expect(render(true)).toContain('class="hidden lg:block border-t border-border pt-2 dark:border-white/8"')
    // Group-label paragraphs carry lg:hidden only when collapsed; on mobile
    // (<lg) that class is inert, so the drawer still shows the labels.
    const labelTag = (html: string): string => {
      const idx = html.indexOf(">Overview<")
      expect(idx).toBeGreaterThan(-1)
      return html.slice(Math.max(0, html.lastIndexOf("<p", idx)), idx)
    }
    expect(labelTag(render(true))).toContain("lg:hidden")
    expect(labelTag(render(false))).not.toContain("lg:hidden")
  })
})
