/**
 * Staff-facing GrabFood order notes.
 *
 * `orderNotes()` in the GrabFood mapper stores an internal routing reference in
 * `orders.notes` — `GrabFood GF-611 (1712345678901234567)` — optionally
 * followed by the scheduled slot. That reference is not a customer remark, so
 * it must never reach the kitchen display or a printed ticket. Anything a
 * genuine remark appends after it is kept; item notes are stored separately
 * and are never touched by this helper.
 */

const SYNTHETIC_GRAB_REFERENCE =
  /^GrabFood\s+(?:order\s+[\w-]{8,}|[\w-]+\s+\([\w-]+\))(?:\s*[·|]\s*scheduled\s+\S+)?(?:\s*[·|]\s*)?/i

/** The note staff should see, or null when it only held the synthetic reference. */
export function visibleGrabOrderNote(
  notes: string | null | undefined
): string | null {
  const trimmed = notes?.trim()
  if (!trimmed) return null
  const remainder = trimmed.replace(SYNTHETIC_GRAB_REFERENCE, '').trim()
  return remainder || null
}
