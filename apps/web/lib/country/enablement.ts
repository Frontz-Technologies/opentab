import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { getCountryProvider } from "./index";
import type { Integration } from "./types";

/**
 * The integrations that are on for one organisation: its country provider
 * declares the kind and the org has an active credential row for it. Screens
 * and tools read this instead of querying credentials themselves. Per org only:
 * a sweep over many orgs needs its own lookup.
 */
export async function enabledIntegrations(
  db: Db,
  org: { id: string; countryCode: string | null },
): Promise<Integration[]> {
  const provider = getCountryProvider(org.countryCode);
  if (provider.integrations.length === 0) return [];

  const rows = await db
    .select({ kind: countryIntegrationCredentials.kind })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, org.id),
        eq(countryIntegrationCredentials.countryCode, provider.code),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  const active = new Set(rows.map((r) => r.kind));
  return provider.integrations.filter((i) => active.has(i.kind));
}

/** Sidebar entries for the integrations that are on and have a dashboard module. */
export function integrationNavItems(
  integrations: Integration[],
): { kind: string; label: string; slug: string }[] {
  return integrations
    .filter((i) => i.dashboardModule)
    .map((i) => ({
      kind: i.kind,
      label: i.label,
      slug: i.settingsPage?.slug ?? i.kind,
    }));
}
