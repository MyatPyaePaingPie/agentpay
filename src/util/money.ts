/**
 * Money is handled internally as integer minor units (cents) so limit math is
 * exact — no binary-float drift when summing spend against a cap. Conversion to
 * and from major units (dollars) happens only at the HTTP boundary.
 */

const MAX_MAJOR = 1_000_000_000; // sanity ceiling ($1B) on a single value

/** Parse an untrusted major-unit amount into integer cents, or null if invalid. */
export function parseAmountToCents(major: unknown): number | null {
  if (typeof major !== 'number' || !Number.isFinite(major) || major <= 0 || major > MAX_MAJOR) {
    return null;
  }
  const cents = Math.round(major * 100);
  // Reject sub-cent precision (e.g. 12.001) rather than silently rounding it.
  if (Math.abs(major * 100 - cents) > 1e-6) return null;
  return cents;
}

/** Convert a trusted major-unit value (e.g. a stored policy limit) to cents. */
export function toCents(major: number): number {
  return Math.round(major * 100);
}

/** Convert integer cents back to a 2-decimal major-unit number for display. */
export function toMajor(cents: number): number {
  return Math.round(cents) / 100;
}
