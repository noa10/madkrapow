import { describe, expect, it, vi } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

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

const { EmployeesPageHeader } = await import("../EmployeesPageHeader")

function openingTag(html: string, tag: string): string {
  const start = html.indexOf(`<${tag}`)
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf(">", start) + 1)
}

describe("EmployeesPageHeader", () => {
  const html = renderToStaticMarkup(React.createElement(EmployeesPageHeader))

  it("wraps the heading and action instead of overflowing a 320px screen", () => {
    const header = openingTag(html, "div")
    expect(header).toContain("flex-wrap")
    expect(header).toContain("gap-3")
  })

  it("uses a compact heading on mobile and restores the desktop size", () => {
    const heading = openingTag(html, "h1")
    expect(heading).toContain("text-xl")
    expect(heading).toContain("sm:text-2xl")
  })

  it("keeps the add-employee action", () => {
    expect(html).toContain('href="/admin/employees/new"')
    expect(html).toContain('aria-label="Add Employee"')
    expect(html).toContain('class="sm:hidden">Add</span>')
    expect(html).toContain('class="hidden sm:inline">Add Employee</span>')
  })
})
