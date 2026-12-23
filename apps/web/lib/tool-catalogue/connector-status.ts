import { and, eq, notLike, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import { enabledIntegrations } from "@/lib/country";
import type { CaveatCode } from "./meta";
import type { ToolContext } from "./types";

/**
 * connector_sync_state rows that still count: myDATA rows need myDATA enabled
 * for the org (`mydataEnabled`), mailbox rows need their own mailbox account.
 */
export function connectedStates(orgId: string, mydataEnabled: boolean): SQL {
  return and(
    mydataEnabled
      ? undefined
      : notLike(connectorSyncStates.connector, "mydata:%"),
    or(
      notLike(connectorSyncStates.connector, "mailbox:%"),
      sql`exists (select 1 from ${mailboxAccounts} where ${mailboxAccounts.orgId} = ${orgId} and 'mailbox:' || ${mailboxAccounts.id}::text = ${connectorSyncStates.connector})`,
    ),
  ) as SQL;
}

/** Whether myDATA is on for the caller's organisation. */
export async function mydataEnabledFor(ctx: ToolContext): Promise<boolean> {
  const enabled = await enabledIntegrations(ctx.db ?? defaultDb, {
    id: ctx.principal.orgId,
    countryCode: ctx.org.countryCode,
  });
  return enabled.some((i) => i.kind === "mydata");
}

/**
 * Caveats for documents that live outside OpenTab until a connector syncs them.
 * A missing document must not read as zero.
 */
export async function syncCaveats(
  ctx: ToolContext,
  knownMydataEnabled?: boolean,
): Promise<CaveatCode[]> {
  const db = ctx.db ?? defaultDb;
  const mydataEnabled = knownMydataEnabled ?? (await mydataEnabledFor(ctx));
  const states = await db
    .select({
      connector: connectorSyncStates.connector,
      lastSuccessAt: connectorSyncStates.lastSuccessAt,
      lastError: connectorSyncStates.lastError,
    })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, ctx.principal.orgId),
        connectedStates(ctx.principal.orgId, mydataEnabled),
      ),
    );
  const [mailbox] = await db
    .select({ id: mailboxAccounts.id })
    .from(mailboxAccounts)
    .where(eq(mailboxAccounts.orgId, ctx.principal.orgId))
    .limit(1);

  if (!mydataEnabled && states.length === 0 && !mailbox) {
    return ["no_connectors"];
  }
  // A connected myDATA that has no row for one of its two kinds never ran it.
  const mydataMissing =
    mydataEnabled &&
    ["mydata:received", "mydata:transmitted"].some(
      (name) => !states.some((s) => s.connector === name),
    );
  // A mailbox account that has no row has not synced yet.
  const mailboxMissing =
    mailbox !== undefined &&
    !states.some((s) => s.connector === `mailbox:${mailbox.id}`);
  const caveats: CaveatCode[] = [];
  if (
    states.length === 0 ||
    mydataMissing ||
    mailboxMissing ||
    states.some((s) => s.lastSuccessAt === null)
  ) {
    caveats.push("never_synced");
  }
  if (states.some((s) => s.lastError)) caveats.push("sync_error");
  return caveats;
}
