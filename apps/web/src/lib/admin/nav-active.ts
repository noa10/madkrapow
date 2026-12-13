/**
 * Which admin nav item owns the current route.
 *
 * The nav must highlight exactly one item. A plain prefix match breaks that:
 * `/admin` is a prefix of every admin route, and `/admin/analytics` is a prefix
 * of `/admin/analytics/reports`, so both the parent and the child would light
 * up. Resolve the single most specific match instead and share it between the
 * sidebar and the mobile bottom nav so they can never disagree.
 */

/**
 * Hrefs that only match their own path. `/admin` is the dashboard: every other
 * admin page lives below it, so prefix-matching it would keep Dashboard active
 * on every admin screen.
 */
const EXACT_ONLY_HREFS = new Set(["/admin"])

export function findActiveNavItem<T extends { href: string }>(
  pathname: string | null,
  items: readonly T[]
): T | undefined {
  if (!pathname) return undefined

  return items
    .filter(
      (item) =>
        item.href === pathname ||
        (!EXACT_ONLY_HREFS.has(item.href) &&
          pathname.startsWith(item.href + "/"))
    )
    .sort((a, b) => b.href.length - a.href.length)[0]
}
