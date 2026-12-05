import { resolveGrabFoodUrl } from '@/lib/storefront/links'

interface GrabOrderLinkProps {
  /** Raw `NEXT_PUBLIC_GRABFOOD_URL`; resolved through `resolveGrabFoodUrl`. */
  url?: string | null
  className?: string
  children?: React.ReactNode
}

/**
 * The single GrabFood call to action. Renders a plain anchor so it works in
 * server components and inside client components without extra hooks.
 */
export function GrabOrderLink({ url, className, children = 'Order on the Grab app' }: GrabOrderLinkProps) {
  return (
    <a
      href={resolveGrabFoodUrl(url)}
      target="_blank"
      rel="noopener noreferrer"
      title="Opens the Grab app"
      data-testid="grab-order-link"
      className={className}
    >
      {children}
    </a>
  )
}
