export type AliasMap = Record<string, string[]>;

function normalise(s: string): string {
  return s.trim().toLowerCase();
}

// Returns the canonical field name matching `header` by name or alias,
// case-insensitively, or null. Field names match too, so the sample CSV works.
export function resolveHeader(
  header: string,
  aliases: AliasMap,
): string | null {
  const needle = normalise(header);
  for (const [canonical, alts] of Object.entries(aliases)) {
    if (
      normalise(canonical) === needle ||
      alts.some((alt) => normalise(alt) === needle)
    ) {
      return canonical;
    }
  }
  return null;
}
