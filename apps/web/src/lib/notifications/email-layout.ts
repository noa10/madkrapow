/**
 * Shared branded email layout for every transactional message Mad Krapow
 * sends through Resend.
 *
 * Email clients are a hostile rendering environment: oklch() is unsupported
 * in most of them, Outlook drops media queries entirely, and dark-mode
 * clients rewrite colours unless told otherwise. The layout therefore uses a
 * plain-hex light theme inline on every element (readable everywhere) and a
 * `prefers-color-scheme: dark` override on top for clients that honour it.
 */

const BRAND = {
  crimson: '#d91b41',
  crimsonDeep: '#b31235',
  charcoal: '#121214',
  paper: '#efece7',
  card: '#ffffff',
  cardDark: '#17171a',
  pageDark: '#0b0b0d',
  panel: '#f7f4ef',
  panelDark: '#1f1f23',
  border: '#e6e0d6',
  borderDark: '#2b2b31',
  ink: '#1c1917',
  inkDark: '#f5f3ef',
  muted: '#6b645c',
  mutedDark: '#b3ada4',
  amber: '#b45309',
  amberDark: '#f59e0b',
  herb: '#15803d',
  herbDark: '#4ade80',
} as const

const FONT_STACK =
  "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, Helvetica, sans-serif"

export type EmailTone = 'crimson' | 'amber' | 'herb'

export interface EmailDetail {
  label: string
  value: string
}

export interface BrandedEmailOptions {
  /** Inbox preview line; never rendered visibly. */
  preheader: string
  /** Small label above the heading, e.g. "Order update". */
  eyebrow?: string
  heading: string
  intro?: string
  paragraphs?: string[]
  details?: EmailDetail[]
  cta?: { label: string; url: string }
  footnote?: string
  tone?: EmailTone
}

export interface RenderedEmail {
  html: string
  text: string
}

/**
 * Escape a value for HTML text and quoted-attribute contexts. Email bodies
 * embed customer names, driver plates and other rows that ultimately come
 * from user input, so nothing dynamic may reach the template unescaped.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function toneColors(tone: EmailTone) {
  switch (tone) {
    case 'amber':
      return { light: BRAND.amber, dark: BRAND.amberDark }
    case 'herb':
      return { light: BRAND.herb, dark: BRAND.herbDark }
    default:
      return { light: BRAND.crimson, dark: BRAND.crimson }
  }
}

export function renderBrandedEmail(options: BrandedEmailOptions): RenderedEmail {
  const tone = options.tone ?? 'crimson'
  const accent = toneColors(tone)
  const baseUrl = 'https://madkrapow.com'

  const paragraphs = options.paragraphs ?? []
  const details = options.details ?? []

  const detailsHtml = details.length > 0
    ? `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mk-panel" bgcolor="${BRAND.panel}" style="margin:24px 0;background-color:${BRAND.panel};border:1px solid ${BRAND.border};border-radius:12px;border-collapse:separate;">
                <tr>
                  <td style="padding:16px 18px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${details.map(detail => `                      <tr>
                        <td class="mk-muted" style="padding:5px 12px 5px 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${BRAND.muted};vertical-align:top;">${escapeHtml(detail.label)}</td>
                        <td class="mk-ink" align="right" style="padding:5px 0;font-family:${FONT_STACK};font-size:14px;line-height:20px;font-weight:600;color:${BRAND.ink};vertical-align:top;">${escapeHtml(detail.value)}</td>
                      </tr>`).join('\n')}
                    </table>
                  </td>
                </tr>
              </table>`
    : ''

  const ctaHtml = options.cta
    ? `
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px;">
                <tr>
                  <td align="center" bgcolor="${accent.light}" style="border-radius:10px;background-color:${accent.light};">
                    <a href="${escapeHtml(options.cta.url)}" style="display:inline-block;padding:14px 28px;font-family:${FONT_STACK};font-size:15px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(options.cta.label)}</a>
                  </td>
                </tr>
              </table>`
    : ''

  const footnoteHtml = options.footnote
    ? `
              <p class="mk-muted" style="margin:24px 0 0;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${BRAND.muted};">${escapeHtml(options.footnote)}</p>`
    : ''

  const html = `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(options.heading)}</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
    table { border-collapse: collapse; }
    img { border: 0; line-height: 100%; outline: none; text-decoration: none; }
    @media (prefers-color-scheme: dark) {
      .mk-page { background-color: ${BRAND.pageDark} !important; }
      .mk-card { background-color: ${BRAND.cardDark} !important; border-color: ${BRAND.borderDark} !important; }
      .mk-ink { color: ${BRAND.inkDark} !important; }
      .mk-muted { color: ${BRAND.mutedDark} !important; }
      .mk-panel { background-color: ${BRAND.panelDark} !important; border-color: ${BRAND.borderDark} !important; }
      .mk-rule { border-color: ${BRAND.borderDark} !important; }
      .mk-accent { color: ${accent.dark} !important; }
    }
    [data-ogsc] .mk-page { background-color: ${BRAND.pageDark} !important; }
    [data-ogsc] .mk-card { background-color: ${BRAND.cardDark} !important; border-color: ${BRAND.borderDark} !important; }
    [data-ogsc] .mk-ink { color: ${BRAND.inkDark} !important; }
    [data-ogsc] .mk-muted { color: ${BRAND.mutedDark} !important; }
    [data-ogsc] .mk-panel { background-color: ${BRAND.panelDark} !important; border-color: ${BRAND.borderDark} !important; }
    [data-ogsc] .mk-accent { color: ${accent.dark} !important; }
  </style>
</head>
<body class="mk-page" bgcolor="${BRAND.paper}" style="margin:0;padding:0;background-color:${BRAND.paper};">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(options.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mk-page" bgcolor="${BRAND.paper}" style="background-color:${BRAND.paper};">
    <tr>
      <td align="center" style="padding:28px 12px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="mk-card" bgcolor="${BRAND.card}" style="width:100%;max-width:600px;background-color:${BRAND.card};border:1px solid ${BRAND.border};border-radius:16px;overflow:hidden;">
          <tr>
            <td bgcolor="${BRAND.charcoal}" style="background-color:${BRAND.charcoal};padding:22px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="52" valign="middle">
                    <img src="${baseUrl}/madkrapow-logo-email.png" width="52" height="52" alt="Mad Krapow" style="display:block;width:52px;height:52px;border-radius:12px;">
                  </td>
                  <td valign="middle" style="padding-left:14px;">
                    <div style="font-family:${FONT_STACK};font-size:18px;line-height:24px;font-weight:800;letter-spacing:0.1em;color:#ffffff;text-transform:uppercase;">Mad Krapow</div>
                    <div style="padding-top:3px;font-family:${FONT_STACK};font-size:12px;line-height:16px;letter-spacing:0.04em;color:#b9b2a8;">Fiery wok. Real food.</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td bgcolor="${accent.light}" style="height:4px;line-height:4px;font-size:0;background-color:${accent.light};">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:34px 32px 30px;">
${options.eyebrow ? `              <p class="mk-accent" style="margin:0 0 10px;font-family:${FONT_STACK};font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${accent.light};">${escapeHtml(options.eyebrow)}</p>` : ''}
              <h1 class="mk-ink" style="margin:0 0 16px;font-family:${FONT_STACK};font-size:26px;line-height:34px;font-weight:800;color:${BRAND.ink};">${escapeHtml(options.heading)}</h1>
${options.intro ? `              <p class="mk-ink" style="margin:0 0 14px;font-family:${FONT_STACK};font-size:15px;line-height:24px;color:${BRAND.ink};">${escapeHtml(options.intro)}</p>` : ''}
${paragraphs.map(paragraph => `              <p class="mk-ink" style="margin:0 0 14px;font-family:${FONT_STACK};font-size:15px;line-height:24px;color:${BRAND.ink};">${escapeHtml(paragraph)}</p>`).join('\n')}
${detailsHtml}
${ctaHtml}
${footnoteHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px;">
              <div class="mk-rule" style="border-top:1px solid ${BRAND.border};line-height:1px;font-size:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:22px 32px 28px;">
              <p class="mk-muted" style="margin:0;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${BRAND.muted};">
                Mad Krapow &middot; Kuala Lumpur, Malaysia<br>
                <a href="${baseUrl}" style="color:${BRAND.muted};text-decoration:underline;">madkrapow.com</a> &middot;
                <a href="mailto:orders@madkrapow.com" style="color:${BRAND.muted};text-decoration:underline;">orders@madkrapow.com</a>
              </p>
              <p class="mk-muted" style="margin:10px 0 0;font-family:${FONT_STACK};font-size:11px;line-height:17px;color:${BRAND.muted};">
                You received this email because you have an account or placed an order at madkrapow.com.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  const textLines: string[] = [
    'MAD KRAPOW',
    '',
    options.eyebrow ? `${options.eyebrow.toUpperCase()}` : '',
    options.heading,
    '',
    options.intro ?? '',
    ...paragraphs,
    ...details.map(detail => `${detail.label}: ${detail.value}`),
    options.cta ? `${options.cta.label}: ${options.cta.url}` : '',
    options.footnote ?? '',
    '',
    '--',
    'Mad Krapow · Kuala Lumpur, Malaysia',
    'madkrapow.com · orders@madkrapow.com',
    'You received this email because you have an account or placed an order at madkrapow.com.',
  ]

  return {
    html,
    text: textLines.filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n'),
  }
}
