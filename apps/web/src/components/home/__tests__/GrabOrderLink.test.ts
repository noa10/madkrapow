import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GrabOrderLink } from '@/components/home/GrabOrderLink'
import { DEFAULT_GRABFOOD_URL } from '@/lib/storefront/links'

// The web vitest project only collects `*.test.ts` (node environment), so
// components are rendered through createElement rather than JSX.
function render(props: React.ComponentProps<typeof GrabOrderLink>): string {
  return renderToStaticMarkup(React.createElement(GrabOrderLink, props))
}

describe('GrabOrderLink', () => {
  it('renders the resolved GrabFood URL in a new tab', () => {
    const html = render({ url: 'https://r.grab.com/o/iIVba6Nf' })
    expect(html).toContain('href="https://r.grab.com/o/iIVba6Nf"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('Order on')
    expect(html).toContain('alt="GrabFood"')
  })

  it('falls back to the store link when the env value is a placeholder', () => {
    const html = render({ url: '#' })
    expect(html).toContain(`href="${DEFAULT_GRABFOOD_URL}"`)
    expect(html).not.toContain('href="#"')
  })

  it('renders the Grab-green button with the official logo and merges classes', () => {
    const html = render({ className: 'w-fit' })
    expect(html).toContain('bg-[#00B14F]')
    expect(html).toContain('grabfood-logo-white')
    expect(html).toContain('alt="GrabFood"')
    expect(html).toContain('Order on')
    expect(html).toContain('rounded-full')
    expect(html).toContain('w-fit')
    expect(html).toContain('data-testid="grab-order-link"')
  })
})
