/**
 * Card and page text of a country integration: the translation under
 * `settingsIntegrations.<kind>Description` when there is one, else the
 * provider's own description.
 */
export function integrationDescription(
  t: { has: (key: string) => boolean; (key: string): string },
  integration: { kind: string; description?: string },
): string | undefined {
  const key = `${integration.kind}Description`;
  return t.has(key) ? t(key) : integration.description;
}
