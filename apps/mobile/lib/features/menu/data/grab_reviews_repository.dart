import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/providers/supabase_provider.dart';

/// Columns the storefront reads. Deliberately excludes anything private.
const grabReviewColumns =
    'id, review_id, rating, description, customer_name, review_created_at';

/// Newest rows read to pick quotes from.
const grabReviewFetchLimit = 300;

/// Quotes shown on the homepage.
const grabReviewQuoteLimit = 6;

/// Below this a written review is too short to read as a quote ("nice", "ok").
const grabReviewMinQuoteLength = 24;

/// Only five-star reviews are quoted; the header average still counts every
/// review, so the showcase stays honest while the quotes are the top of the
/// range.
const grabReviewMinQuoteRating = 5;

class GrabReview {
  const GrabReview({
    required this.id,
    required this.rating,
    required this.description,
    required this.customerName,
    required this.reviewCreatedAt,
  });

  final String id;
  final int rating;
  final String description;
  final String customerName;
  final String reviewCreatedAt;
}

class GrabReviewSummary {
  const GrabReviewSummary({
    required this.averageRating,
    required this.reviewCount,
    required this.quotes,
  });

  /// Average across every synced review, to one decimal.
  final double averageRating;

  /// Every synced review, including the ones that are not quotable.
  final int reviewCount;

  /// Newest high-rated reviews with usable text, capped for the homepage.
  final List<GrabReview> quotes;
}

/// Whole-table totals, computed by the database (`grab_review_stats`) so the
/// count and average stay exact as the table grows past the page read for
/// quotes.
class GrabReviewStats {
  const GrabReviewStats({
    required this.reviewCount,
    required this.averageRating,
  });

  final int reviewCount;
  final double averageRating;
}

GrabReview? toGrabReview(Map<String, dynamic> row) {
  final rawId = row['id'] ?? row['review_id'];
  final id = rawId is String ? rawId.trim() : '';
  final rawRating = row['rating'];
  if (id.isEmpty || rawRating is! num) return null;

  final rating = rawRating.toInt();
  if (rating < 1 || rating > 5) return null;

  return GrabReview(
    id: id,
    rating: rating,
    description: _asString(row['description']),
    customerName: _asString(row['customer_name']),
    reviewCreatedAt: _asString(row['review_created_at']),
  );
}

String _asString(Object? value) => value is String ? value.trim() : '';

double? _asDouble(Object? value) {
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value);
  return null;
}

/// Normalises the RPC result. PostgREST returns a table function's rows as an
/// array, and `numeric`/`bigint` can arrive as strings, so both are coerced.
/// Anything unusable returns `null` and the caller falls back to the read rows.
GrabReviewStats? toGrabReviewStats(Object? data) {
  Map<String, dynamic>? row;
  if (data is List && data.isNotEmpty) {
    final first = data.first;
    if (first is Map<String, dynamic>) row = first;
  } else if (data is Map<String, dynamic>) {
    row = data;
  }
  if (row == null) return null;

  final reviewCount = _asDouble(row['review_count']);
  final averageRating = _asDouble(row['average_rating']);
  if (reviewCount == null || averageRating == null) return null;
  if (reviewCount <= 0 || averageRating <= 0) return null;

  return GrabReviewStats(
    reviewCount: reviewCount.round(),
    averageRating: averageRating,
  );
}

double _roundToOneDecimal(double value) => (value * 10).round() / 10;

/// Builds the homepage summary, or `null` when there is nothing worth showing —
/// a section with no rating and no quotes is worse than no section at all.
///
/// [stats] (the whole-table count and average) wins when present; without it
/// the totals fall back to the rows given.
GrabReviewSummary? summarizeGrabReviews(
  List<Map<String, dynamic>>? rows, {
  GrabReviewStats? stats,
}) {
  final reviews = <GrabReview>[];
  for (final row in rows ?? const <Map<String, dynamic>>[]) {
    final review = toGrabReview(row);
    if (review != null) reviews.add(review);
  }

  if (reviews.isEmpty) return null;

  final quotes = reviews
      .where(
        (review) =>
            review.rating >= grabReviewMinQuoteRating &&
            review.description.length >= grabReviewMinQuoteLength,
      )
      .toList()
    // Newest first; the DB already orders this way, but the summary must not
    // depend on the caller remembering to.
    ..sort((a, b) => b.reviewCreatedAt.compareTo(a.reviewCreatedAt));

  if (quotes.isEmpty) return null;

  final usableStats = stats != null && stats.reviewCount > 0 ? stats : null;
  final averageRating = usableStats != null
      ? _roundToOneDecimal(usableStats.averageRating)
      : _roundToOneDecimal(
          reviews.fold<int>(0, (sum, review) => sum + review.rating) /
              reviews.length,
        );

  return GrabReviewSummary(
    averageRating: averageRating,
    reviewCount: usableStats?.reviewCount ?? reviews.length,
    quotes: quotes.take(grabReviewQuoteLimit).toList(growable: false),
  );
}

class GrabReviewsRepository {
  GrabReviewsRepository(this._supabase);

  final SupabaseClient _supabase;

  Future<GrabReviewSummary?> fetchSummary() async {
    final results = await Future.wait<Object?>([
      _fetchRows(),
      _fetchStats(),
    ]);
    final rows = results[0] as List<Map<String, dynamic>>?;
    if (rows == null) return null;
    return summarizeGrabReviews(rows, stats: results[1] as GrabReviewStats?);
  }

  Future<List<Map<String, dynamic>>?> _fetchRows() async {
    try {
      final data = await _supabase
          .from('grab_reviews')
          .select(grabReviewColumns)
          .order('review_created_at', ascending: false)
          .limit(grabReviewFetchLimit);
      return (data as List).cast<Map<String, dynamic>>();
    } catch (error) {
      debugPrint('Failed to fetch Grab reviews: $error');
      return null;
    }
  }

  Future<GrabReviewStats?> _fetchStats() async {
    // The stats function is an optimisation, not a dependency: if it is
    // missing or errors, the summary falls back to the rows read above.
    try {
      return toGrabReviewStats(await _supabase.rpc('grab_review_stats'));
    } catch (error) {
      debugPrint('Failed to fetch Grab review stats: $error');
      return null;
    }
  }
}

final grabReviewsRepositoryProvider = Provider<GrabReviewsRepository>((ref) {
  return GrabReviewsRepository(ref.watch(supabaseProvider));
});

final grabReviewSummaryProvider = FutureProvider<GrabReviewSummary?>((ref) {
  return ref.watch(grabReviewsRepositoryProvider).fetchSummary();
});
