import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_mobile/features/menu/data/grab_reviews_repository.dart';
import 'package:madkrapow_mobile/features/menu/presentation/widgets/grab_reviews_section.dart';

Map<String, dynamic> _row({
  String id = 'review-1',
  String reviewId = 'grab-review-1',
  Object? rating = 5,
  String description =
      'The basil chicken rice is fiery and fragrant, and the fried egg is '
      'perfect.',
  String customerName = 'Aina',
  String createdAt = '2026-12-01T10:00:00Z',
}) {
  return {
    'id': id,
    'review_id': reviewId,
    'rating': rating,
    'description': description,
    'customer_name': customerName,
    'review_created_at': createdAt,
  };
}

void main() {
  group('toGrabReview', () {
    test('falls back to review_id when id is missing', () {
      final review = toGrabReview({'review_id': 'grab-9', 'rating': 5});

      expect(review, isNotNull);
      expect(review!.id, 'grab-9');
      expect(review.description, '');
      expect(review.customerName, '');
    });

    test('rejects rows without an id', () {
      expect(toGrabReview(_row(id: '', reviewId: '')), isNull);
    });

    test('rejects ratings outside 1..5 and non-numeric ratings', () {
      expect(toGrabReview(_row(rating: 0)), isNull);
      expect(toGrabReview(_row(rating: 6)), isNull);
      expect(toGrabReview(_row(rating: '5')), isNull);
      expect(toGrabReview(_row(rating: null)), isNull);
    });

    test('accepts numeric ratings and trims text', () {
      final review = toGrabReview(
        _row(rating: 4.0, description: '  Great food  ', customerName: ' Aina '),
      );

      expect(review!.rating, 4);
      expect(review.description, 'Great food');
      expect(review.customerName, 'Aina');
    });
  });

  group('toGrabReviewStats', () {
    test('reads a PostgREST row array with string numerics', () {
      final stats = toGrabReviewStats([
        {'review_count': '128', 'average_rating': '4.83'},
      ]);

      expect(stats, isNotNull);
      expect(stats!.reviewCount, 128);
      expect(stats.averageRating, 4.83);
    });

    test('reads a single map', () {
      final stats = toGrabReviewStats({
        'review_count': 12,
        'average_rating': 4.5,
      });

      expect(stats!.reviewCount, 12);
      expect(stats.averageRating, 4.5);
    });

    test('returns null for unusable payloads', () {
      expect(toGrabReviewStats(null), isNull);
      expect(toGrabReviewStats(<Object?>[]), isNull);
      expect(toGrabReviewStats('nope'), isNull);
      expect(toGrabReviewStats(<String, dynamic>{}), isNull);
      expect(
        toGrabReviewStats({'review_count': 0, 'average_rating': 4.5}),
        isNull,
      );
      expect(
        toGrabReviewStats({'review_count': 3, 'average_rating': 0}),
        isNull,
      );
    });
  });

  group('summarizeGrabReviews', () {
    test('returns null when there is nothing to show', () {
      expect(summarizeGrabReviews(null), isNull);
      expect(summarizeGrabReviews(const []), isNull);
      expect(summarizeGrabReviews([_row(id: '', reviewId: '')]), isNull);
    });

    test('returns null when no review is quotable', () {
      expect(
        summarizeGrabReviews([
          // Long enough, but only four stars.
          _row(rating: 4),
          // Five stars, but too short to read as a quote.
          _row(id: 'review-2', description: 'Nice'),
        ]),
        isNull,
      );
    });

    test('quotes the newest high-rated long reviews, capped at six', () {
      final rows = [
        for (var day = 1; day <= 8; day++)
          _row(
            id: 'review-$day',
            createdAt: '2026-12-0${day}T10:00:00Z',
          ),
      ];

      final summary = summarizeGrabReviews(rows);

      expect(summary, isNotNull);
      expect(summary!.quotes, hasLength(grabReviewQuoteLimit));
      expect(summary.quotes.first.id, 'review-8');
      expect(summary.quotes.last.id, 'review-3');
    });

    test('falls back to the rows for the average and count', () {
      final summary = summarizeGrabReviews([
        _row(id: 'review-1', rating: 5),
        _row(id: 'review-2', rating: 4),
      ]);

      expect(summary!.averageRating, 4.5);
      expect(summary.reviewCount, 2);
      expect(summary.quotes, hasLength(1));
    });

    test('prefers whole-table stats when present', () {
      final summary = summarizeGrabReviews(
        [_row(rating: 5)],
        stats: const GrabReviewStats(reviewCount: 128, averageRating: 4.83),
      );

      expect(summary!.averageRating, 4.8);
      expect(summary.reviewCount, 128);
    });

    test('ignores stats with no reviews', () {
      final summary = summarizeGrabReviews(
        [_row(rating: 5)],
        stats: const GrabReviewStats(reviewCount: 0, averageRating: 0),
      );

      expect(summary!.averageRating, 5.0);
      expect(summary.reviewCount, 1);
    });
  });

  group('GrabReviewsSection', () {
    const summary = GrabReviewSummary(
      averageRating: 4.8,
      reviewCount: 128,
      quotes: [
        GrabReview(
          id: 'review-1',
          rating: 5,
          description: 'The basil chicken rice is fiery and fragrant.',
          customerName: 'Aina',
          reviewCreatedAt: '2026-12-01T10:00:00Z',
        ),
        GrabReview(
          id: 'review-2',
          rating: 5,
          description: 'Fast delivery and the food still arrived hot.',
          customerName: '',
          reviewCreatedAt: '2026-11-30T10:00:00Z',
        ),
      ],
    );

    Future<void> pumpSection(
      WidgetTester tester, {
      required GrabReviewSummary sectionSummary,
      VoidCallback? onLeaveReview,
      Size size = const Size(1179, 3000),
      double devicePixelRatio = 3,
    }) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = devicePixelRatio;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData.dark(),
          home: Scaffold(
            body: SingleChildScrollView(
              child: GrabReviewsSection(
                summary: sectionSummary,
                onLeaveReview: onLeaveReview,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('renders the rating header, quotes and CTA', (tester) async {
      final semantics = tester.ensureSemantics();
      var tapped = false;

      await pumpSection(
        tester,
        sectionSummary: summary,
        onLeaveReview: () => tapped = true,
      );

      expect(find.text('LOVED ON GRABFOOD'), findsOneWidget);
      expect(find.text('What our customers say'), findsOneWidget);
      expect(find.text('4.8'), findsOneWidget);
      expect(find.text('from 128 GrabFood reviews'), findsOneWidget);
      expect(
        find.text('“The basil chicken rice is fiery and fragrant.”'),
        findsOneWidget,
      );
      expect(
        find.text('“Fast delivery and the food still arrived hot.”'),
        findsOneWidget,
      );
      expect(find.text('Aina'), findsOneWidget);
      expect(find.text('GrabFood customer'), findsOneWidget);
      expect(find.text('Verified GrabFood order'), findsNWidgets(2));
      expect(find.bySemanticsLabel('Rated 5 out of 5'), findsNWidgets(2));
      expect(tester.takeException(), isNull);

      await tester.ensureVisible(find.text('Leave a review on GrabFood'));
      await tester.tap(find.text('Leave a review on GrabFood'));
      expect(tapped, isTrue);

      semantics.dispose();
    });

    testWidgets('uses the singular review label for a single review', (
      tester,
    ) async {
      await pumpSection(
        tester,
        sectionSummary: const GrabReviewSummary(
          averageRating: 5,
          reviewCount: 1,
          quotes: [
            GrabReview(
              id: 'review-1',
              rating: 5,
              description: 'The basil chicken rice is fiery and fragrant.',
              customerName: 'Aina',
              reviewCreatedAt: '2026-12-01T10:00:00Z',
            ),
          ],
        ),
      );

      expect(find.text('from 1 GrabFood review'), findsOneWidget);
      expect(find.text('5.0'), findsOneWidget);
    });

    testWidgets('lays out every quote on a wide viewport', (tester) async {
      await pumpSection(
        tester,
        size: const Size(3000, 3000),
        sectionSummary: const GrabReviewSummary(
          averageRating: 4.9,
          reviewCount: 3,
          quotes: [
            GrabReview(
              id: 'review-1',
              rating: 5,
              description: 'The basil chicken rice is fiery and fragrant.',
              customerName: 'Aina',
              reviewCreatedAt: '2026-12-01T10:00:00Z',
            ),
            GrabReview(
              id: 'review-2',
              rating: 5,
              description: 'Fast delivery and the food still arrived hot.',
              customerName: 'Ben',
              reviewCreatedAt: '2026-11-30T10:00:00Z',
            ),
            GrabReview(
              id: 'review-3',
              rating: 5,
              description: 'The fried egg is perfect every single time.',
              customerName: 'Chong',
              reviewCreatedAt: '2026-11-29T10:00:00Z',
            ),
          ],
        ),
        onLeaveReview: () {},
      );

      expect(find.text('Aina'), findsOneWidget);
      expect(find.text('Ben'), findsOneWidget);
      expect(find.text('Chong'), findsOneWidget);
      expect(find.text('Verified GrabFood order'), findsNWidgets(3));
      expect(tester.takeException(), isNull);
    });

    testWidgets('renders the CTA without a tap handler', (tester) async {
      await pumpSection(tester, sectionSummary: summary);

      expect(find.text('Leave a review on GrabFood'), findsOneWidget);
      expect(
        find.widgetWithText(InkWell, 'Leave a review on GrabFood'),
        findsNothing,
      );
      expect(tester.takeException(), isNull);
    });
  });
}
