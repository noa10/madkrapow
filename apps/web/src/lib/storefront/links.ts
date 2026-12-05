/**
 * Public storefront links.
 *
 * Kept free of server-only imports so the hero, the "how to order" section and
 * tests can all resolve the same GrabFood URL.
 */

/** Live GrabFood store link for Mad Krapow TTDI Jaya. */
export const DEFAULT_GRABFOOD_URL =
  'https://food.grab.com/my/en/restaurant/mad-krapow-ttdi-jaya-delivery/1-C36JLBD2PFD3LA'

/**
 * Resolves the GrabFood CTA target. Unset, blank, placeholder (`#`) and
 * non-http values fall back to the known store link instead of rendering a
 * dead call to action.
 */
export function resolveGrabFoodUrl(value?: string | null): string {
  const trimmed = value?.trim() ?? ''
  if (!trimmed || trimmed === '#') return DEFAULT_GRABFOOD_URL

  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return DEFAULT_GRABFOOD_URL
    }
    // `https://` parses without a host; a host-less link is still dead.
    if (!url.hostname) return DEFAULT_GRABFOOD_URL
    return trimmed
  } catch {
    return DEFAULT_GRABFOOD_URL
  }
}
