// Client-safe: the import wizard imports this, so it must not pull in the
// server-only AI modules that `ai-match.ts` uses.

export const MAX_SAMPLE_CHARS = 32;
export const MAX_SAMPLES_PER_COLUMN = 3;
// Bounds on the headers sent with the samples; the server action checks the same.
export const MAX_HEADERS = 1000;
export const MAX_HEADER_CHARS = 500;
// Bound the sample-collection scan to the first N rows. Without this,
// a column that's mostly empty in a 50k-row CSV walks the entire array
// looking for 3 non-empty values. 200 is generous: even if a column is
// 95% empty, we'll still find ≥3 non-empty samples in expectation.
const MAX_ROWS_SCANNED_FOR_SAMPLES = 200;

// Used by the wizard before invoking the server action so the action only
// ever receives a few KB of samples instead of the full CSV.
export function buildSamplesByHeader(
  rows: Record<string, string>[],
  headers: string[],
): Record<string, string[]> {
  const scanned =
    rows.length > MAX_ROWS_SCANNED_FOR_SAMPLES
      ? rows.slice(0, MAX_ROWS_SCANNED_FOR_SAMPLES)
      : rows;
  const out: Record<string, string[]> = {};
  for (const header of headers) {
    const samples: string[] = [];
    for (const row of scanned) {
      const v = row[header];
      if (v && v.trim().length > 0) {
        samples.push(
          v.length > MAX_SAMPLE_CHARS ? v.slice(0, MAX_SAMPLE_CHARS) : v,
        );
        if (samples.length >= MAX_SAMPLES_PER_COLUMN) break;
      }
    }
    out[header] = samples;
  }
  return out;
}
