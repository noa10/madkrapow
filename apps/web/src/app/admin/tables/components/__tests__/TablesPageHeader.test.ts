import { describe, expect, it } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TablesPageHeader } from "../TablesPageHeader"

function openingTag(html: string, tag: string): string {
  const start = html.indexOf(`<${tag}`)
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf(">", start) + 1)
}

function render(printDisabled = false): string {
  return renderToStaticMarkup(
    React.createElement(TablesPageHeader, {
      printDisabled,
      onPrint: () => {},
      onAdd: () => {},
    })
  )
}

describe("TablesPageHeader", () => {
  const html = render()

  it("stacks the QR actions on a 320px screen instead of overflowing", () => {
    const actions = html.match(/<div class="([^"]*flex-col[^"]*)"/)?.[1] ?? ""
    expect(actions).toContain("w-full")
    expect(actions).toContain("sm:w-auto")
    expect(actions).toContain("flex-col")
    expect(actions).toContain("sm:flex-row")
  })

  it("makes each action full width on mobile and content width on desktop", () => {
    const buttons = Array.from(html.matchAll(/<button\b[^>]*>/g), ([tag]) => tag)
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(button).toContain("w-full")
      expect(button).toContain("sm:w-auto")
    }
  })

  it("keeps both table actions and the print gate", () => {
    expect(html).toContain("Print QR sheet")
    expect(html).toContain("Add table")
    expect(openingTag(render(true), "button")).toContain("disabled")
  })

  it("keeps the responsive page header wrapper", () => {
    expect(openingTag(html, "header")).toContain("flex-wrap")
  })
})
