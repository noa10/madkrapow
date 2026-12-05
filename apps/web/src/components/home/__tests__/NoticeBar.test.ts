import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NoticeBar } from '@/components/home/NoticeBar'

function render(props: React.ComponentProps<typeof NoticeBar>): string {
  return renderToStaticMarkup(React.createElement(NoticeBar, props))
}

const base = {
  text: 'Free delivery today',
  speedSeconds: 30,
  bgColor: '#00B14F',
  textColor: '#FFFFFF',
}

describe('NoticeBar', () => {
  it('renders the message twice so the loop has no gap', () => {
    const html = render(base)
    const matches = html.match(/Free delivery today/g) ?? []
    expect(matches).toHaveLength(2)
  })

  it('applies the admin colours and duration', () => {
    const html = render({ ...base, bgColor: '#123456', textColor: '#FEDCBA', speedSeconds: 45 })
    expect(html).toContain('background-color:#123456')
    expect(html).toContain('color:#FEDCBA')
    expect(html).toContain('animation-duration:45s')
    expect(html).toContain('notice-marquee')
  })

  it('hides the duplicate copy from assistive tech and labels the region', () => {
    const html = render(base)
    expect(html).toContain('aria-label="Store announcement"')
    expect(html).toContain('role="region"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('data-testid="notice-bar"')
  })
})
