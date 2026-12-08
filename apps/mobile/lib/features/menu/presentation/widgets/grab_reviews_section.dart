import 'package:flutter/material.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

import '../../data/grab_reviews_repository.dart';

/// Social proof from the store's GrabFood listing.
///
/// Mirrors `apps/web/src/components/home/GrabReviewsSection.tsx`: a rating
/// header, a "leave a review" CTA, and up to six quoted reviews. The home
/// screen hides the whole section when the summary is `null`, which keeps an
/// empty table from leaving a stranded heading behind.
class GrabReviewsSection extends StatelessWidget {
  const GrabReviewsSection({
    super.key,
    required this.summary,
    this.onLeaveReview,
  });

  static const Color grabGreen = Color(0xFF00B14F);
  static const Color starColor = Color(0xFFFFB800);

  final GrabReviewSummary summary;
  final VoidCallback? onLeaveReview;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: const Key('grab-reviews'),
      padding: const EdgeInsets.fromLTRB(16, 40, 16, 40),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1152),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              LayoutBuilder(
                builder: (context, constraints) {
                  final header = _Header(summary: summary);
                  final cta = _LeaveReviewCta(onTap: onLeaveReview);
                  if (constraints.maxWidth >= 600) {
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Expanded(child: header),
                        const SizedBox(width: 16),
                        cta,
                      ],
                    );
                  }
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      header,
                      const SizedBox(height: 12),
                      cta,
                    ],
                  );
                },
              ),
              const SizedBox(height: 18),
              _QuoteGrid(quotes: summary.quotes),
            ],
          ),
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.summary});

  final GrabReviewSummary summary;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final count = summary.reviewCount;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Loved on GrabFood',
          style: theme.textTheme.labelSmall?.copyWith(
            fontSize: 11,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.1,
            color: AppColors.emberText,
          ),
        ),
        const SizedBox(height: 4),
        Text(
          'What our customers say',
          style: theme.textTheme.headlineMedium?.copyWith(
            fontSize: 22,
            fontWeight: FontWeight.w800,
            height: 1.15,
            letterSpacing: -0.4,
          ),
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            _Stars(rating: summary.averageRating),
            const SizedBox(width: 8),
            Text(
              summary.averageRating.toStringAsFixed(1),
              style: theme.textTheme.bodyMedium?.copyWith(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: AppColors.foreground,
              ),
            ),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                'from $count GrabFood ${count == 1 ? 'review' : 'reviews'}',
                style: theme.textTheme.bodyMedium?.copyWith(
                  fontSize: 13,
                  color: AppColors.muted,
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _LeaveReviewCta extends StatelessWidget {
  const _LeaveReviewCta({this.onTap});

  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Icon(Icons.star, size: 16, color: Colors.white),
        const SizedBox(width: 8),
        Flexible(
          child: Text(
            'Leave a review on GrabFood',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.labelLarge?.copyWith(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              letterSpacing: 0,
              color: Colors.white,
            ),
          ),
        ),
      ],
    );

    if (onTap == null) {
      return Container(
        constraints: const BoxConstraints(minHeight: 44),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
        alignment: Alignment.center,
        decoration: const BoxDecoration(
          color: GrabReviewsSection.grabGreen,
          borderRadius: AppRadii.pillRadius,
        ),
        child: label,
      );
    }

    return Material(
      color: GrabReviewsSection.grabGreen,
      shape: const StadiumBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const StadiumBorder(),
        child: Container(
          constraints: const BoxConstraints(minHeight: 44),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
          alignment: Alignment.center,
          child: label,
        ),
      ),
    );
  }
}

class _QuoteGrid extends StatelessWidget {
  const _QuoteGrid({required this.quotes});

  static const double _gap = 12;

  final List<GrabReview> quotes;

  int _columns(double width) {
    if (width >= 900) return 3;
    if (width >= 600) return 2;
    return 1;
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = _columns(constraints.maxWidth);
        final rows = <Widget>[];
        for (var start = 0; start < quotes.length; start += columns) {
          final rowQuotes = quotes.skip(start).take(columns).toList();
          rows.add(
            IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var index = 0; index < columns; index++) ...[
                    if (index > 0) const SizedBox(width: _gap),
                    Expanded(
                      child: index < rowQuotes.length
                          ? _QuoteCard(review: rowQuotes[index])
                          : const SizedBox.shrink(),
                    ),
                  ],
                ],
              ),
            ),
          );
          if (start + columns < quotes.length) {
            rows.add(const SizedBox(height: _gap));
          }
        }
        return Column(children: rows);
      },
    );
  }
}

class _QuoteCard extends StatelessWidget {
  const _QuoteCard({required this.review});

  final GrabReview review;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final initial = review.customerName.isEmpty
        ? 'G'
        : String.fromCharCode(review.customerName.runes.first).toUpperCase();

    return AppCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            label: 'Rated ${review.rating} out of 5',
            child: ExcludeSemantics(child: _Stars(rating: review.rating)),
          ),
          const SizedBox(height: 10),
          Text(
            '“${review.description}”',
            style: theme.textTheme.bodyMedium?.copyWith(
              fontSize: 13,
              height: 1.55,
              color: AppColors.muted,
            ),
          ),
          const SizedBox(height: 10),
          const Spacer(),
          Row(
            children: [
              Container(
                width: 32,
                height: 32,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: GrabReviewsSection.grabGreen.withValues(alpha: 0.15),
                  shape: BoxShape.circle,
                ),
                child: Text(
                  initial,
                  style: theme.textTheme.labelSmall?.copyWith(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: GrabReviewsSection.grabGreen,
                  ),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      review.customerName.isEmpty
                          ? 'GrabFood customer'
                          : review.customerName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.labelSmall?.copyWith(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.foreground,
                      ),
                    ),
                    Text(
                      'Verified GrabFood order',
                      style: theme.textTheme.labelSmall?.copyWith(
                        fontSize: 11,
                        color: AppColors.muted,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _Stars extends StatelessWidget {
  const _Stars({required this.rating});

  final num rating;

  @override
  Widget build(BuildContext context) {
    final filled = rating.round();
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var index = 1; index <= 5; index++) ...[
          if (index > 1) const SizedBox(width: 2),
          Icon(
            Icons.star,
            size: 14,
            color: index <= filled
                ? GrabReviewsSection.starColor
                : AppColors.muted.withValues(alpha: 0.4),
          ),
        ],
      ],
    );
  }
}
