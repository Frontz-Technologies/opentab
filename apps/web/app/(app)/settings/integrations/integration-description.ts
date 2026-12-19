/**
 * Card and page text for a country integration. Prefers
 * settingsIntegrations.<kind>Description, else provider description.
 */
export function integrationDescription(
  t: { has: (key: string) => boolean; (key: string): string },
  integration: { kind: string; description?: string },
): string | undefined {
  const key = `${integration.kind}Description`;
  return t.has(key) ? t(key) : integration.description;
}
