import { unstable_cache } from 'next/cache'
import { createPublicClient } from '@/lib/supabase/public'
import {
  GRAB_REVIEW_COLUMNS,
  GRAB_REVIEW_FETCH_LIMIT,
  summarizeGrabReviews,
  type GrabReviewRow,
  type GrabReviewStats,
  type GrabReviewSummary,
} from '@/lib/storefront/reviews'

export const GRAB_REVIEWS_CACHE_TAG = 'grab-reviews'

/** Whole-table count and average, so the header does not stop at the page read. */
export const GRAB_REVIEW_STATS_RPC = 'grab_review_stats'

type StatsRow = { review_count?: unknown; average_rating?: unknown }

/**
 * Normalises the RPC result. PostgREST returns a table function's rows as an
 * array, and `numeric`/`bigint` can arrive as strings, so both are coerced.
 * Anything unusable returns `null` and the caller falls back to the read rows.
 */
export function toGrabReviewStats(data: unknown): GrabReviewStats | null {
  const row = (Array.isArray(data) ? data[0] : data) as StatsRow | null | undefined
  if (!row) return null

  const reviewCount = Number(row.review_count)
  const averageRating = Number(row.average_rating)
  if (!Number.isFinite(reviewCount) || !Number.isFinite(averageRating)) return null
  if (reviewCount <= 0 || averageRating <= 0) return null

  return { reviewCount: Math.round(reviewCount), averageRating }
}

/**
 * Public Grab review summary for the homepage showcase.
 *
 * Reviews arrive from grab-fetcher-bot once a day, so a five-minute cache is
 * plenty and keeps the homepage off the database for repeat visitors. Any
 * failure returns `null`, which hides the section rather than erroring the
 * storefront.
 */
async function fetchGrabReviewSummary(): Promise<GrabReviewSummary | null> {
  const supabase = createPublicClient()

  const [reviewsResult, statsResult] = await Promise.all([
    supabase
      .from('grab_reviews')
      .select(GRAB_REVIEW_COLUMNS)
      .order('review_created_at', { ascending: false })
      .limit(GRAB_REVIEW_FETCH_LIMIT),
    supabase.rpc(GRAB_REVIEW_STATS_RPC),
  ])

  if (reviewsResult.error) {
    console.error('Failed to fetch Grab reviews:', reviewsResult.error)
    return null
  }

  // The stats function is an optimisation, not a dependency: if it is missing
  // or errors, the summary falls back to the rows read above.
  if (statsResult.error) {
    console.error('Failed to fetch Grab review stats:', statsResult.error)
  }

  return summarizeGrabReviews(
    (reviewsResult.data ?? []) as GrabReviewRow[],
    statsResult.error ? null : toGrabReviewStats(statsResult.data)
  )
}

export const getGrabReviewSummary = unstable_cache(
  fetchGrabReviewSummary,
  ['grab-review-summary'],
  { revalidate: 300, tags: [GRAB_REVIEWS_CACHE_TAG] }
)
