import { describe, expect, it } from 'vitest'
import { escapeHtml, renderBrandedEmail } from '../email-layout'

describe('escapeHtml', () => {
  it('neutralises every HTML-significant character', () => {
    expect(escapeHtml(`<script>alert("x") & 'y'</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;',
    )
  })

  it('renders nullish values as an empty string', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(undefined)).toBe('')
  })
})

describe('renderBrandedEmail', () => {
  it('ships a light theme inline with dark-mode overrides', () => {
    const { html } = renderBrandedEmail({
      preheader: 'Payment received',
      eyebrow: 'Payment received',
      heading: 'Order confirmed',
      intro: 'The kitchen is firing up your order.',
      details: [{ label: 'Order', value: '#MK-1001' }],
      cta: { label: 'View your order', url: 'https://madkrapow.com/order/abc' },
    })

    expect(html).toContain('<meta name="color-scheme" content="light dark">')
    expect(html).toContain('@media (prefers-color-scheme: dark)')
    expect(html).toContain('.mk-card')
    expect(html).toContain('#d91b41')
    expect(html).toContain('https://madkrapow.com/madkrapow-logo-email.png')
    expect(html).toContain('href="https://madkrapow.com/order/abc"')
    expect(html).toContain('Payment received')
    expect(html).toContain('#MK-1001')
  })

  it('escapes dynamic content in the HTML and keeps a plain-text alternative', () => {
    const { html, text } = renderBrandedEmail({
      preheader: 'Update',
      heading: 'Hello <b>there</b>',
      intro: 'Driver "Ali" & plate <WXY>',
      details: [{ label: '<Order>', value: '"><script>alert(1)</script>' }],
      cta: { label: 'Track', url: 'https://madkrapow.com/order/a?x=1&y=2' },
    })

    expect(html).not.toContain('<b>there</b>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;b&gt;there&lt;/b&gt;')
    expect(html).toContain('&quot;&gt;&lt;script&gt;')
    expect(text).toContain('Hello <b>there</b>')
    expect(text).toContain('Driver "Ali" & plate <WXY>')
    expect(text).toContain('Track: https://madkrapow.com/order/a?x=1&y=2')
    expect(text).not.toContain('<html')
  })
})
