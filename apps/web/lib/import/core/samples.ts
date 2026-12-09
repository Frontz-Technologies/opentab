// Client-safe: the import wizard imports this, so it must not pull in the
// server-only AI modules that `ai-match.ts` uses.

const MAX_SAMPLE_CHARS = 32;
const MAX_SAMPLES_PER_COLUMN = 3;
// Bound the sample-collection scan to the first N rows. Without this,
// a column that's mostly empty in a 50k-row CSV walks the entire array
// looking for 3 non-empty values. 200 is generous: even if a column is
// 95% empty, we'll still find ≥3 non-empty samples in expectation.
const MAX_ROWS_SCANNED_FOR_SAMPLES = 200;

// The server applies the same sample limits to whatever the browser sends, so the
// provider never gets more samples than the AI settings page states.
export function limitSamplesForHeaders(
  samplesByHeader: Record<string, string[]>,
  headers: string[],
): Record<string, string[]> {
  // fromEntries defines own properties, so a header such as "__proto__"
  // is plain data and never writes to the prototype.
  return Object.fromEntries(
    headers.map((header) => {
      const raw = Object.hasOwn(samplesByHeader, header)
        ? samplesByHeader[header]
        : [];
      const samples = (Array.isArray(raw) ? raw : [])
        .filter((v): v is string => typeof v === "string")
        .slice(0, MAX_SAMPLES_PER_COLUMN)
        .map((v) => v.slice(0, MAX_SAMPLE_CHARS));
      return [header, samples];
    }),
  );
}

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
