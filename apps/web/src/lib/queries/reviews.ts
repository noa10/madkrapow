import { unstable_cache } from 'next/cache'
import { createPublicClient } from '@/lib/supabase/public'
import {
  GRAB_REVIEW_COLUMNS,
  GRAB_REVIEW_FETCH_LIMIT,
  summarizeGrabReviews,
  type GrabReviewRow,
  type GrabReviewSummary,
} from '@/lib/storefront/reviews'

export const GRAB_REVIEWS_CACHE_TAG = 'grab-reviews'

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

  const { data, error } = await supabase
    .from('grab_reviews')
    .select(GRAB_REVIEW_COLUMNS)
    .order('review_created_at', { ascending: false })
    .limit(GRAB_REVIEW_FETCH_LIMIT)

  if (error) {
    console.error('Failed to fetch Grab reviews:', error)
    return null
  }

  return summarizeGrabReviews((data ?? []) as GrabReviewRow[])
}

export const getGrabReviewSummary = unstable_cache(
  fetchGrabReviewSummary,
  ['grab-review-summary'],
  { revalidate: 300, tags: [GRAB_REVIEWS_CACHE_TAG] }
)
