export type Fact = string | number | boolean | null;
export type Facts = Record<string, Fact>;
/** What a write changes: one entry per field that differs. */
export type Diff = Record<string, { before: Fact; after: Fact }>;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The fields that differ; a missing field counts as null. */
export function diffOf(before: Facts, after: Facts): Diff {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const diff: Diff = {};
  for (const key of keys.sort()) {
    const b = before[key] ?? null;
    const a = after[key] ?? null;
    if (b !== a) diff[key] = { before: b, after: a };
  }
  return diff;
}

/** The same string for the same changes, whatever the key order (jsonb reorders keys). */
export function diffKey(diff: Diff): string {
  return JSON.stringify(
    Object.keys(diff)
      .sort()
      .map((field) => [field, diff[field].before, diff[field].after]),
  );
}

export function sameDiff(a: unknown, b: unknown): boolean {
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  return diffKey(a as Diff) === diffKey(b as Diff);
}
