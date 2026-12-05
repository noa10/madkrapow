/**
 * GrabFood review showcase.
 *
 * `grab_reviews` is written by grab-fetcher-bot and read here. Nothing in this
 * module touches the network so the summary rules (which reviews are quotable,
 * how the average is computed) are unit-testable and identical on every render.
 */

export type GrabReview = {
  id: string
  rating: number
  description: string
  customerName: string
  reviewCreatedAt: string
  recommendedItems: string[]
}

export type GrabReviewSummary = {
  /** Average across every synced review, to one decimal. */
  averageRating: number
  /** Every synced review, including the ones that are not quotable. */
  reviewCount: number
  /** Newest high-rated reviews with usable text, capped for the homepage. */
  quotes: GrabReview[]
}

/** Columns the storefront reads. Deliberately excludes anything private. */
export const GRAB_REVIEW_COLUMNS =
  'id, review_id, rating, description, customer_name, review_created_at, recommended_items'

/** How many rows we are willing to read to compute the average. */
export const GRAB_REVIEW_FETCH_LIMIT = 300

/** Quotes shown on the homepage. */
export const GRAB_REVIEW_QUOTE_LIMIT = 6

/** Below this a written review is too short to read as a quote ("nice", "ok"). */
export const GRAB_REVIEW_MIN_QUOTE_LENGTH = 24

/**
 * Only five-star reviews are quoted.
 *
 * Four-star reviews are often critical ("taste could be better, but the price
 * is fair") and read as a complaint when lifted out of context on a marketing
 * section. The average rating beside the quotes still counts every review, so
 * the header stays honest even though the quotes are the top of the range.
 */
export const GRAB_REVIEW_MIN_QUOTE_RATING = 5

export type GrabReviewRow = {
  id?: string | null
  review_id?: string | null
  rating?: number | null
  description?: string | null
  customer_name?: string | null
  review_created_at?: string | null
  recommended_items?: string[] | null
}

export function toGrabReview(row: GrabReviewRow): GrabReview | null {
  const id = row.id ?? row.review_id
  if (!id || typeof row.rating !== 'number') return null
  if (row.rating < 1 || row.rating > 5) return null

  return {
    id,
    rating: row.rating,
    description: (row.description ?? '').trim(),
    customerName: (row.customer_name ?? '').trim(),
    reviewCreatedAt: row.review_created_at ?? '',
    recommendedItems: Array.isArray(row.recommended_items)
      ? row.recommended_items.filter((item): item is string => typeof item === 'string')
      : [],
  }
}

/**
 * Builds the homepage summary, or `null` when there is nothing worth showing —
 * a section with no rating and no quotes is worse than no section at all.
 */
export function summarizeGrabReviews(
  rows: GrabReviewRow[] | null | undefined
): GrabReviewSummary | null {
  const reviews = (rows ?? [])
    .map(toGrabReview)
    .filter((review): review is GrabReview => review !== null)

  if (reviews.length === 0) return null

  const total = reviews.reduce((sum, review) => sum + review.rating, 0)
  const averageRating = Math.round((total / reviews.length) * 10) / 10

  const quotes = reviews
    .filter(
      (review) =>
        review.rating >= GRAB_REVIEW_MIN_QUOTE_RATING &&
        review.description.length >= GRAB_REVIEW_MIN_QUOTE_LENGTH
    )
    // Newest first; the DB already orders this way, but the summary must not
    // depend on the caller remembering to.
    .sort((a, b) => b.reviewCreatedAt.localeCompare(a.reviewCreatedAt))
    .slice(0, GRAB_REVIEW_QUOTE_LIMIT)

  if (quotes.length === 0) return null

  return { averageRating, reviewCount: reviews.length, quotes }
}
