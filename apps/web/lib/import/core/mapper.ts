import type { AliasMap } from "./alias-table";
import { resolveHeader } from "./alias-table";

export type Mapping = Record<string, string | null>;

// Maps CSV headers to canonical fields; unknown headers map to null so the
// wizard's Map step can offer a Skip / pick one dropdown.
export function autoMap(headers: string[], aliases: AliasMap): Mapping {
  const out: Mapping = {};
  for (const h of headers) out[h] = resolveHeader(h, aliases);
  return out;
}

// Merge user overrides on top of the auto-mapped result. Override of
// `null` is meaningful — user is explicitly skipping that column.
export function applyOverrides(auto: Mapping, overrides: Mapping): Mapping {
  return { ...auto, ...overrides };
}
