import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { getCountryProvider } from "./index";
import type { Integration, IntegrationSync } from "@opentab/country-kit";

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

/**
 * The integration that a credential row of this country and kind is for, when
 * it declares a sync; undefined for an unknown country or kind. For sweeps
 * that hold a credential row and no organisation.
 */
export function syncIntegration(
  countryCode: string,
  kind: string,
): (Integration & { sync: IntegrationSync }) | undefined {
  const provider = getCountryProvider(countryCode);
  if (provider.code !== countryCode) return undefined;
  const found = provider.integrations.find((i) => i.kind === kind);
  return found?.sync ? { ...found, sync: found.sync } : undefined;
}
