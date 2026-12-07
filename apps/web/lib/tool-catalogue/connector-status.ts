import { and, eq, sql } from "drizzle-orm";
import {
  connectorSyncStates,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import type { CaveatCode } from "./meta";
import type { ToolContext } from "./types";

/**
 * Caveats about documents that live outside OpenTab until a connector brings
 * them in. A missing document must not read as "zero": the output says when
 * nothing is configured, nothing has synced yet, or the last sync failed.
 */
export async function syncCaveats(ctx: ToolContext): Promise<CaveatCode[]> {
  const db = ctx.db ?? defaultDb;
  const [credentials] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, ctx.orgId),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  const states = await db
    .select({
      lastSuccessAt: connectorSyncStates.lastSuccessAt,
      lastError: connectorSyncStates.lastError,
    })
    .from(connectorSyncStates)
    .where(eq(connectorSyncStates.orgId, ctx.orgId));

  if ((credentials?.n ?? 0) === 0 && states.length === 0) {
    return ["no_connectors"];
  }
  const caveats: CaveatCode[] = [];
  if (states.length === 0 || states.some((s) => s.lastSuccessAt === null)) {
    caveats.push("never_synced");
  }
  if (states.some((s) => s.lastError)) caveats.push("sync_error");
  return caveats;
}
