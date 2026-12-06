import { resolveGrabFoodUrl } from '@/lib/storefront/links'
import { cn } from '@/lib/utils'

interface GrabOrderLinkProps {
  /** Raw `NEXT_PUBLIC_GRABFOOD_URL`; resolved through `resolveGrabFoodUrl`. */
  url?: string | null
  className?: string
}

/**
 * The single GrabFood call to action: the Grab-green pill with the Grab
 * wordmark (#00B14F is GrabFood's brand green). Renders a plain anchor so it
 * works in server components and inside client components without extra
 * hooks.
 */
export function GrabOrderLink({ url, className }: GrabOrderLinkProps) {
  return (
    <a
      href={resolveGrabFoodUrl(url)}
      target="_blank"
      rel="noopener noreferrer"
      title="Opens the Grab app"
      data-testid="grab-order-link"
      className={cn(
        'inline-flex min-h-10 items-center gap-2 rounded-full bg-[#00B14F] px-4 text-white shadow-[0_10px_24px_-12px_rgba(0,177,79,0.9)] transition hover:brightness-105 active:translate-y-px',
        className,
      )}
    >
      <span
        aria-hidden
        className="text-[17px] font-black lowercase leading-none tracking-tight"
      >
        grab
      </span>
      <span className="text-[13px] font-bold leading-none">Order on GrabFood</span>
    </a>
  )
}
