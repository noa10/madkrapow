import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_merchant/core/utils/order_notes.dart';

void main() {
  group('visibleOrderNote', () {
    test('hides the synthetic GrabFood reference', () {
      expect(
        visibleOrderNote(
          notes: 'GrabFood GF-611 (2409123456789012345)',
          source: 'grabfood',
        ),
        isNull,
      );
    });

    test('hides the synthetic reference when it has no short number', () {
      expect(
        visibleOrderNote(
          notes: 'GrabFood order 2409123456789012345',
          source: 'grabfood',
        ),
        isNull,
      );
    });

    test('hides the reference together with a scheduled note', () {
      expect(
        visibleOrderNote(
          notes:
              'GrabFood GF-611 (2409123456789012345) · scheduled '
              '2026-12-12T18:30:00+08:00',
          source: 'grabfood',
        ),
        isNull,
      );
    });

    test('keeps a genuine Grab remark', () {
      expect(
        visibleOrderNote(notes: 'GrabFood order no onions', source: 'grabfood'),
        'GrabFood order no onions',
      );
      expect(
        visibleOrderNote(
          notes: 'Less spicy, no cutlery please',
          source: 'grabfood',
        ),
        'Less spicy, no cutlery please',
      );
    });

    test('keeps a genuine remark appended after the synthetic reference', () {
      expect(
        visibleOrderNote(
          notes: 'GrabFood GF-611 (12345678-EXAMPLE) | No onions',
          source: 'grabfood',
        ),
        'No onions',
      );
      expect(
        visibleOrderNote(
          notes: 'GrabFood GF-611 (2409123456789012345) · Less spicy',
          source: 'grabfood',
        ),
        'Less spicy',
      );
    });

    test('keeps a lookalike note on a non-Grab order', () {
      expect(
        visibleOrderNote(
          notes: 'GrabFood GF-611 (2409123456789012345)',
          source: 'web',
        ),
        'GrabFood GF-611 (2409123456789012345)',
      );
    });

    test('treats blank notes as absent', () {
      expect(visibleOrderNote(notes: '   ', source: 'grabfood'), isNull);
      expect(visibleOrderNote(notes: null, source: 'grabfood'), isNull);
    });
  });
}
