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
  { key: "analytics", href: "/admin/analytics", label: "Analytics", icon: BarChart3, roles: ["admin"] },
  { key: "reports", href: "/admin/analytics/reports", label: "Reports", icon: FileBarChart2, roles: ["admin"] },
  { key: "employees", href: "/admin/employees", label: "Employees", icon: Users, roles: ["admin"] },
]

function render(): string {
  return renderToStaticMarkup(
    React.createElement(AdminBottomNav, { navItems })
  )
}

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
