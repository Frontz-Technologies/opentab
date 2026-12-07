import { and, eq, notLike, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import type { CaveatCode } from "./meta";
import type { ToolContext } from "./types";

/**
 * Condition on `connector_sync_state` rows that still count. A myDATA row is
 * left behind when the credentials are removed, so it counts only while an
 * active myDATA credential exists. Other connectors always count.
 */
export function connectedStates(orgId: string): SQL {
  return or(
    notLike(connectorSyncStates.connector, "mydata:%"),
    sql`exists (select 1 from ${countryIntegrationCredentials} where ${countryIntegrationCredentials.orgId} = ${orgId} and ${countryIntegrationCredentials.kind} = 'mydata' and ${countryIntegrationCredentials.isActive} = true)`,
  ) as SQL;
}

/**
 * Caveats about documents that live outside OpenTab until a connector brings
 * them in. A missing document must not read as "zero": the output says when
 * nothing is configured, nothing has synced yet, or the last sync failed.
 */
export async function syncCaveats(ctx: ToolContext): Promise<CaveatCode[]> {
  const db = ctx.db ?? defaultDb;
  const credentials = await db
    .select({ kind: countryIntegrationCredentials.kind })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, ctx.orgId),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  const states = await db
    .select({
      connector: connectorSyncStates.connector,
      lastSuccessAt: connectorSyncStates.lastSuccessAt,
      lastError: connectorSyncStates.lastError,
    })
    .from(connectorSyncStates)
    .where(
      and(eq(connectorSyncStates.orgId, ctx.orgId), connectedStates(ctx.orgId)),
    );

  if (credentials.length === 0 && states.length === 0) {
    return ["no_connectors"];
  }
  // A connected myDATA that has no row for one of its two kinds never ran it.
  const mydataMissing =
    credentials.some((c) => c.kind === "mydata") &&
    ["mydata:received", "mydata:transmitted"].some(
      (name) => !states.some((s) => s.connector === name),
    );
  const caveats: CaveatCode[] = [];
  if (
    states.length === 0 ||
    mydataMissing ||
    states.some((s) => s.lastSuccessAt === null)
  ) {
    caveats.push("never_synced");
  }
  if (states.some((s) => s.lastError)) caveats.push("sync_error");
  return caveats;
}
