import { Star } from 'lucide-react'
import { resolveGrabFoodUrl } from '@/lib/storefront/links'
import type { GrabReviewSummary } from '@/lib/storefront/reviews'

interface GrabReviewsSectionProps {
  /** Precomputed on the server; `null` hides the whole section. */
  summary: GrabReviewSummary | null
  /** Raw `NEXT_PUBLIC_GRABFOOD_URL`; resolved through `resolveGrabFoodUrl`. */
  grabUrl?: string | null
}

function Stars({ rating, className = '' }: { rating: number; className?: string }) {
  const filled = Math.round(rating)
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} aria-hidden>
      {[1, 2, 3, 4, 5].map((index) => (
        <Star
          key={index}
          className={
            index <= filled
              ? 'h-[14px] w-[14px] fill-[#FFB800] text-[#FFB800]'
              : 'h-[14px] w-[14px] text-muted-foreground/40'
          }
        />
      ))}
    </span>
  )
}

/**
 * Social proof from the store's GrabFood listing.
 *
 * Rendered as a server component so the quotes and the rating are in the
 * initial HTML (and indexable). Returns nothing when there is no usable
 * summary, which keeps an empty table from leaving a stranded heading behind.
 */
export function GrabReviewsSection({ summary, grabUrl }: GrabReviewsSectionProps) {
  if (!summary) return null

  const href = resolveGrabFoodUrl(grabUrl ?? process.env.NEXT_PUBLIC_GRABFOOD_URL)
  const { averageRating, reviewCount, quotes } = summary

  return (
    <section
      id="reviews"
      data-testid="grab-reviews"
      className="relative scroll-mt-[var(--topbar-h)] px-4 py-10 sm:px-6 lg:px-8 lg:py-14"
    >
      <div className="mx-auto max-w-6xl">
        <div className="mb-[18px] flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.11em] text-ember-text">
              Loved on GrabFood
            </p>
            <h2 className="mt-1 font-display text-[clamp(1.375rem,1.15rem+0.9vw,1.875rem)] font-extrabold leading-[1.15] tracking-[-0.02em] text-foreground">
              What our customers say
            </h2>
            <div className="mt-2 flex items-center gap-2">
              <Stars rating={averageRating} />
              <p className="text-[13px] font-semibold text-foreground">
                {averageRating.toFixed(1)}
                <span className="ml-1.5 font-normal text-muted-foreground">
                  from {reviewCount} GrabFood {reviewCount === 1 ? 'review' : 'reviews'}
                </span>
              </p>
            </div>
          </div>

          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="grab-review-cta"
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#00B14F] px-5 py-2.5 text-[13px] font-bold text-white shadow-[0_10px_24px_-14px_#00B14F] transition hover:bg-[#009944] [[data-theme=light]_&]:bg-[#06753E] [[data-theme=light]_&]:hover:bg-[#055D33]"
          >
            <Star className="h-[16px] w-[16px] fill-white" aria-hidden />
            Leave a review on GrabFood
          </a>
        </div>

        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {quotes.map((review) => {
            const initial = review.customerName.charAt(0).toUpperCase()
            return (
              <li
                key={review.id}
                className="flex flex-col gap-2.5 rounded-2xl border border-border bg-surface p-4"
              >
                <Stars rating={review.rating} />
                {/* The stars are decorative, so the rating needs a text
                    alternative or a screen reader never hears it. */}
                <span className="sr-only">Rated {review.rating} out of 5</span>
                <p className="text-[13px] leading-5 text-muted-foreground">
                  “{review.description}”
                </p>
                <div className="mt-auto flex items-center gap-2.5 pt-1">
                  <span className="grid h-8 w-8 flex-none place-items-center rounded-full bg-[#00B14F]/15 text-[12px] font-bold text-[#00B14F] [[data-theme=light]_&]:text-[#06753E]">
                    {initial || 'G'}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-semibold text-foreground">
                      {review.customerName || 'GrabFood customer'}
                    </p>
                    <p className="text-[11px] text-muted-foreground">Verified GrabFood order</p>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}
