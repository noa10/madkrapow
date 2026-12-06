import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GrabReviewsSection } from '@/components/home/GrabReviewsSection'
import type { GrabReviewSummary } from '@/lib/storefront/reviews'

function render(props: React.ComponentProps<typeof GrabReviewsSection>): string {
  return renderToStaticMarkup(React.createElement(GrabReviewsSection, props))
}

const summary: GrabReviewSummary = {
  averageRating: 4.8,
  reviewCount: 42,
  quotes: [
    {
      id: 'a',
      rating: 5,
      description: 'The phad kra phao was properly spicy and arrived still hot.',
      customerName: 'Aisyah',
      reviewCreatedAt: '2026-02-01T00:00:00.000Z',
    },
    {
      id: 'b',
      rating: 4,
      description: 'Portions are generous and the basil chicken is excellent.',
      customerName: '',
      reviewCreatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
}

describe('GrabReviewsSection', () => {
  it('renders nothing when there is no summary', () => {
    expect(render({ summary: null })).toBe('')
  })

  it('shows the average, the review count and the quotes', () => {
    const html = render({ summary })
    expect(html).toContain('4.8')
    expect(html).toContain('from 42 GrabFood reviews')
    expect(html).toContain('phad kra phao was properly spicy')
    expect(html).toContain('Aisyah')
    expect(html).toContain('data-testid="grab-reviews"')
  })

  it('falls back to a neutral name for an empty customer name', () => {
    expect(render({ summary })).toContain('GrabFood customer')
  })

  it('states each quote rating for screen readers', () => {
    const html = render({ summary })
    expect(html).toContain('Rated 5 out of 5')
    expect(html).toContain('Rated 4 out of 5')
  })

  it('links the review call to action at the resolved GrabFood store', () => {
    const html = render({ summary, grabUrl: 'https://r.grab.com/o/abc' })
    expect(html).toContain('href="https://r.grab.com/o/abc"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('Leave a review on GrabFood')
  })
})
