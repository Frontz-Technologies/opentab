type Fact = string | number | boolean | null;
export type Facts = Record<string, Fact>;
/** What a write changes: one entry per field that differs. */
export type Diff = Record<string, { before: Fact; after: Fact }>;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A fact whose name starts with `_` is compared at the run and never shown. */
export const isHidden = (key: string) => key.startsWith("_");

const isShown = (key: string, always: readonly string[]) =>
  always.some((a) =>
    a.endsWith("*") ? key.startsWith(a.slice(0, -1)) : a === key,
  );

/**
 * The fields that differ, a missing field counting as null; the fields named
 * in `always` and every hidden one are kept when they do not differ, so the
 * run compares them too.
 */
export function diffOf(
  before: Facts,
  after: Facts,
  always: readonly string[] = [],
): Diff {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const diff: Diff = {};
  for (const key of keys.sort()) {
    const b = before[key] ?? null;
    const a = after[key] ?? null;
    const kept = isHidden(key) || isShown(key, always);
    if (b !== a || (kept && a !== null)) diff[key] = { before: b, after: a };
  }
  return diff;
}

/** What may leave the server: no hidden field. The one place that removes them. */
export function visibleDiff(diff: Diff): Diff {
  return Object.fromEntries(
    Object.entries(diff).filter(([key]) => !isHidden(key)),
  );
}

/** True when no visible field differs; kept and hidden fields do not count. */
export const changesNothing = (diff: Diff) =>
  Object.entries(visibleDiff(diff)).every(([, v]) => v.before === v.after);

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
