/**
 * Parses an HTTP Retry-After header value into a delay in milliseconds.
 * Accepts a non-negative integer (seconds) or an HTTP-date. Returns `null`
 * when the value is absent, blank or unparseable.
 */
export function parseRetryAfter(
  value: string | undefined,
  nowMs: number,
): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;

  if (/^\d+$/.test(trimmed)) {
    if (trimmed.length > 10) return null;
    return Number(trimmed) * 1000;
  }

  // An HTTP-date always contains letters (day and month names); this keeps
  // values like "1.5" or "-5" from being read as loose dates.
  if (!/[A-Za-z]/.test(trimmed)) return null;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, parsed - nowMs);
}
