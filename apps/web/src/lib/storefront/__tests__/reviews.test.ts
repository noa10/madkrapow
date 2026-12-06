import { describe, expect, it } from 'vitest'
import {
  GRAB_REVIEW_QUOTE_LIMIT,
  summarizeGrabReviews,
  type GrabReviewRow,
} from '@/lib/storefront/reviews'

const LONG = 'The phad kra phao was properly spicy and arrived still hot.'

function row(overrides: Partial<GrabReviewRow> = {}): GrabReviewRow {
  return {
    id: `review-${Math.random()}`,
    rating: 5,
    description: LONG,
    customer_name: 'Aisyah',
    review_created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('summarizeGrabReviews', () => {
  it('returns null with no rows, so the section can hide itself', () => {
    expect(summarizeGrabReviews([])).toBeNull()
    expect(summarizeGrabReviews(null)).toBeNull()
  })

  it('averages every review but quotes only five-star reviews with real text', () => {
    const summary = summarizeGrabReviews([
      row({ id: 'a', rating: 5 }),
      row({ id: 'b', rating: 4 }),
      row({ id: 'c', rating: 1, description: 'Cold food, very disappointing order.' }),
      row({ id: 'd', rating: 5, description: 'Nice' }),
    ])

    expect(summary).not.toBeNull()
    // 5 + 4 + 1 + 5 = 15 over 4 reviews.
    expect(summary!.averageRating).toBe(3.8)
    expect(summary!.reviewCount).toBe(4)
    // The four-star review counts towards the average but is not quoted.
    expect(summary!.quotes.map((quote) => quote.id)).toEqual(['a'])
  })

  it('hides the section when no review is quotable', () => {
    expect(
      summarizeGrabReviews([row({ rating: 2, description: 'Not for me, sorry.' })])
    ).toBeNull()
  })

  it('does not quote a four-star review, however well written', () => {
    expect(
      summarizeGrabReviews([
        row({
          id: 'four',
          rating: 4,
          description: 'Taste can improve but the portion was generous for the price.',
        }),
      ])
    ).toBeNull()
  })

  it('sorts newest first and caps the quote count', () => {
    const rows = Array.from({ length: GRAB_REVIEW_QUOTE_LIMIT + 4 }, (_, index) =>
      row({
        id: `r${index}`,
        review_created_at: `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
      })
    )

    const summary = summarizeGrabReviews(rows)

    expect(summary!.quotes).toHaveLength(GRAB_REVIEW_QUOTE_LIMIT)
    expect(summary!.quotes[0].id).toBe(`r${GRAB_REVIEW_QUOTE_LIMIT + 3}`)
  })

  it('drops malformed rows instead of failing the section', () => {
    const summary = summarizeGrabReviews([
      row({ id: 'ok' }),
      row({ id: undefined, review_id: undefined }),
      row({ rating: 9 }),
      { id: 'c', rating: null },
    ])

    expect(summary!.reviewCount).toBe(1)
  })

  it('uses the whole-table stats for the header when they are supplied', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' })]
    const summary = summarizeGrabReviews(rows, { reviewCount: 128, averageRating: 4.52 })

    // The page read is only the newest slice; the header must not stop there.
    expect(summary!.reviewCount).toBe(128)
    expect(summary!.averageRating).toBe(4.5)
  })

  it('ignores unusable stats and falls back to the rows it was given', () => {
    const rows = [row({ id: 'a', rating: 5 }), row({ id: 'b', rating: 4 })]
    const summary = summarizeGrabReviews(rows, { reviewCount: 0, averageRating: 0 })

    expect(summary!.reviewCount).toBe(2)
    expect(summary!.averageRating).toBe(4.5)
  })

  it('normalises missing optional fields', () => {
    const summary = summarizeGrabReviews([
      row({ customer_name: null, description: `  ${LONG}  ` }),
    ])

    expect(summary!.quotes[0].customerName).toBe('')
    expect(summary!.quotes[0].description).toBe(LONG)
  })
})
