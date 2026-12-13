import { describe, expect, it } from "vitest"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TableCard } from "../TableCard"
import { tableQrUrl } from "@/lib/pos/tables"
import type { TableWithToken } from "@/lib/pos/types"

const table: TableWithToken = {
  id: "table-1",
  label: "Window 1",
  zone: "Front",
  seats: 4,
  is_active: true,
  sort_order: 1,
  qr_token: "0123456789abcdef0123456789abcdef",
}

const baseUrl = "https://madkrapow.com"
const qrUrl = tableQrUrl(table.qr_token, baseUrl)

function render(): string {
  return renderToStaticMarkup(
    React.createElement(TableCard, {
      table,
      baseUrl,
      busy: false,
      onEdit: () => {},
      onRotate: () => {},
      onToggleActive: () => {},
    })
  )
}

function openingTagAt(html: string, index: number, tag: string): string {
  const start = html.lastIndexOf(`<${tag}`, index)
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf(">", start) + 1)
}

describe("TableCard responsive layout", () => {
  const html = render()

  it("lets the card shrink inside the responsive grid so a long QR URL cannot widen the page", () => {
    const article = openingTagAt(html, html.indexOf("<article"), "article")
    expect(article).toContain("min-w-0")
  })

  it("truncates the long QR URL inside the card", () => {
    const urlIndex = html.indexOf(qrUrl)
    expect(urlIndex).toBeGreaterThan(-1)
    const urlParagraph = openingTagAt(html, urlIndex, "p")
    expect(urlParagraph).toContain("truncate")
    expect(urlParagraph).toContain("min-w-0")
  })

  it("keeps the QR code and all four table actions", () => {
    expect(html).toContain(`aria-label="QR code for table ${table.label}"`)
    for (const label of ["Edit", "Download", "Copy link", "Rotate QR"]) {
      expect(html).toContain(label)
    }
  })
})
