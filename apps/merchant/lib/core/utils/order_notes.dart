/// Order-level notes as the kitchen should read them.
///
/// Grab orders carry a synthetic reference in `orders.notes`, written by the
/// web mapper as `GrabFood GF-<n> (<order id>)` or `GrabFood order <order id>`,
/// optionally followed by `· scheduled <time>`. It is useful for support but
/// noise on a kitchen ticket, so it is hidden while any genuine remark —
/// appended after the reference — is kept. Item-level remarks never pass
/// through here; they stay on their own `order_items.notes` field.
library;

/// Matches the synthetic reference and an optional scheduled suffix.
///
/// The bare id is required to be at least eight
/// characters so a genuine remark that merely starts with the words
/// "GrabFood order" is not mistaken for the synthetic reference.
final _syntheticGrabReference = RegExp(
  r'^GrabFood\s+(?:order\s+[\w-]{8,}|[\w-]+\s+\([\w-]+\))'
  r'(?:\s*[·|]\s*scheduled\s+\S+)?'
  r'(?:\s*[·|]\s*)?',
  caseSensitive: false,
);

/// Returns [notes] with a synthetic GrabFood reference removed.
///
/// Returns null when nothing customer-authored remains. Non-Grab orders are
/// returned unchanged, even when their note looks like a Grab reference.
String? visibleOrderNote({required String? notes, required String? source}) {
  final note = notes?.trim();
  if (note == null || note.isEmpty) return null;
  if (source != 'grabfood') return note;

  final match = _syntheticGrabReference.firstMatch(note);
  if (match == null) return note;

  final remainder = note.substring(match.end).trim();
  return remainder.isEmpty ? null : remainder;
}
