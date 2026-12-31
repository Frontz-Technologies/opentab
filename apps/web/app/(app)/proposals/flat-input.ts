import type { Prim } from "@/components/ai/proposal-model";

/**
 * A proposed input as the card edits it: one field per value, named by its
 * path (`lines.0.quantity`, `lines.0.taxes.0.rate`).
 */
export function flatFields(input: object, prefix = ""): Record<string, Prim> {
  return Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) =>
      value !== null && typeof value === "object"
        ? Object.entries(flatFields(value, `${prefix}${key}.`))
        : [[`${prefix}${key}`, value as Prim]],
    ),
  );
}

/**
 * The stored input with the card's fields put back by their paths. What the
 * card never held (an empty list) stays. Null for a path the input does not
 * have: an edit changes values and adds none.
 */
export function withFields(
  input: object,
  fields: Record<string, Prim>,
): Record<string, unknown> | null {
  const out = structuredClone(input) as Record<string, unknown>;
  for (const [path, value] of Object.entries(fields)) {
    const keys = path.split(".");
    const last = keys.pop()!;
    let at: Record<string, unknown> = out;
    for (const key of keys) {
      const next = Object.hasOwn(at, key) ? at[key] : null;
      if (next === null || typeof next !== "object") return null;
      at = next as Record<string, unknown>;
    }
    if (!Object.hasOwn(at, last)) return null;
    at[last] = value;
  }
  return out;
}
