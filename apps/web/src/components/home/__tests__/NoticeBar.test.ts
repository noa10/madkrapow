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
  it('renders both loop halves so the seam is invisible', () => {
    const html = render(base)
    const matches = html.match(/Free delivery today/g) ?? []
    // One screen-reader copy plus one copy in each half of the track.
    expect(matches).toHaveLength(3)
    expect(html).toContain('notice-marquee')
  })

  it('applies the admin colours and duration', () => {
    const html = render({ ...base, bgColor: '#123456', textColor: '#FEDCBA', speedSeconds: 45 })
    expect(html).toContain('background-color:#123456')
    expect(html).toContain('color:#FEDCBA')
    expect(html).toContain('animation-duration:45s')
  })

  it('exposes the message once to assistive tech and hides the animated copies', () => {
    const html = render(base)
    expect(html).toContain('aria-label="Store announcement"')
    expect(html).toContain('role="region"')
    expect(html).toContain('class="sr-only"')
    const track = html.slice(html.indexOf('notice-marquee'))
    expect(track).toContain('aria-hidden="true"')
    expect(html).toContain('data-testid="notice-bar"')
  })

  it('offers a keyboard-accessible pause control (WCAG 2.2.2)', () => {
    const html = render(base)
    expect(html).toContain('data-testid="notice-bar-toggle"')
    expect(html).toContain('aria-label="Pause announcement"')
    expect(html).toContain('aria-pressed="false"')
  })
})
