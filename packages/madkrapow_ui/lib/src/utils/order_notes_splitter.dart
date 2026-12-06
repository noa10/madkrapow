/// Splits a flattened channel-order notes string into per-selection segments.
///
/// The GrabFood sync (`apps/web/src/lib/grabfood/mapper.ts` `itemNotes()`)
/// joins item specifications and selections into a single `order_items.notes`
/// string with `' | '` separators instead of structured modifier rows. Callers
/// render each segment as its own vertical row; a notes string without any
/// separator is free-form text and should be rendered as a single note line.
///
/// Mirrors the web admin's `OrderItemNotes.tsx`: segments are trimmed and
/// empty/whitespace-only segments are dropped, so `'   |   '` yields nothing.
List<String> splitOrderNotes(String? notes) => (notes ?? '')
    .split('|')
    .map((segment) => segment.trim())
    .where((segment) => segment.isNotEmpty)
    .toList();
