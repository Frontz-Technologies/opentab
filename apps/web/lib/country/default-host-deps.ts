import { and, eq } from "drizzle-orm";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { outboundAllowlist, safeFetch } from "@/lib/net-safety";
import type { HostDeps } from "./host";

export const defaultHostDeps: HostDeps = {
  async fetch(url, init) {
    const res = await safeFetch(url, init);
    return {
      status: res.status,
      headers: res.headers as Record<string, string | string[] | undefined>,
      body: res.body,
    };
  },
  operatorHosts: () => outboundAllowlist(),
  async loadStoredConfig(orgId, countryCode, kind) {
    const [row] = await db
      .select({ configJson: countryIntegrationCredentials.configJson })
      .from(countryIntegrationCredentials)
      .where(
        and(
          eq(countryIntegrationCredentials.orgId, orgId),
          eq(countryIntegrationCredentials.countryCode, countryCode),
          eq(countryIntegrationCredentials.kind, kind),
          eq(countryIntegrationCredentials.isActive, true),
        ),
      );
    return row?.configJson as Record<string, unknown> | undefined;
  },
  logger: createLogger,
  now: () => new Date(),
};
