import 'package:flutter_test/flutter_test.dart';
import 'package:madkrapow_ui/madkrapow_ui.dart';

void main() {
  group('splitOrderNotes', () {
    test('returns empty for null notes', () {
      expect(splitOrderNotes(null), isEmpty);
    });

    test('returns empty for empty notes', () {
      expect(splitOrderNotes(''), isEmpty);
    });

    test('returns a single free-form note unchanged', () {
      expect(splitOrderNotes('Less oil please'), ['Less oil please']);
    });

    test('splits pipe-separated channel selections', () {
      expect(
        splitOrderNotes('Pedas | Plastik | 135g | Thai Holy Basil (Krapow)'),
        ['Pedas', 'Plastik', '135g', 'Thai Holy Basil (Krapow)'],
      );
    });

    test('trims segments and drops empty ones', () {
      expect(
        splitOrderNotes('  Pedas  |  | Plastik '),
        ['Pedas', 'Plastik'],
      );
    });

    test('yields nothing for whitespace-only segments', () {
      expect(splitOrderNotes('   |   '), isEmpty);
    });
  });
}
