import { z } from "zod";
import { and, asc, eq, sql } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import { REVENUE_BASIS } from "@/lib/reports";
import {
  connectedStates,
  mydataEnabledFor,
  syncCaveats,
} from "./connector-status";
import { metaSchema, buildMeta, type CaveatCode } from "./meta";
import { defineCapability } from "../../core/define";
import {
  SYNC_KINDS,
  neverSyncedConnector,
  normalizeConnectorRow,
  type SyncConnector,
} from "./sync-status-rows";

/** Rows read from the table. */
const MAX_ROWS = 20;
/** The rows plus the two myDATA kinds and the mailbox that can have no row yet. */
const MAX_CONNECTORS = MAX_ROWS + 3;

const outputSchema = z.object({
  connectors: z
    .array(
      z.object({
        kind: z.enum(SYNC_KINDS),
        state: z.enum(["ok", "error", "never_synced"]),
        /** What the state does and does not say. */
        note: z.string(),
        lastSuccessAt: z.iso.datetime().nullable(),
        lastStartedAt: z.iso.datetime().nullable(),
        hoursSinceSuccess: z.number().nullable(),
        /** A short code such as `auth_failed`, or "error". Never raw text. */
        lastError: z.string().max(40).nullable(),
        counts: z.record(z.string(), z.number()),
      }),
    )
    .max(MAX_CONNECTORS),
  summary: z.object({
    configured: z.number().int(),
    neverSynced: z.number().int(),
    withErrors: z.number().int(),
    oldestSuccess: z.iso.datetime().nullable(),
  }),
  meta: metaSchema,
});

export const getSyncStatus = defineCapability({
  name: "get_sync_status",
  entity: "insight",
  operation: "act",
  action: "get_sync_status",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Connector sync status",
  description:
    "What each connector (tax office myDATA received and transmitted documents, mailbox) did on its last sync (a long sync runs in several steps): ok, error (with a short code) or never_synced, when it last succeeded and the counts it reported. " +
    "'ok' means the last sync finished, not that every document arrived. A configured connector that never ran, mailbox included, is never_synced. " +
    "Nothing configured gives no connectors and the no_connectors caveat. It only reads: it never starts a sync, and meta.basis does not apply to it.",
  input: z.strictObject({}),
  output: outputSchema,
  handler: async (ctx) => {
    const db = ctx.db;
    const now = ctx.now();
    const mydataEnabled = await mydataEnabledFor(ctx);
    // Every query is scoped by the caller's organisation.
    const rows = await db
      .select({
        connector: connectorSyncStates.connector,
        lastStartedAt: connectorSyncStates.lastStartedAt,
        lastSuccessAt: connectorSyncStates.lastSuccessAt,
        lastError: connectorSyncStates.lastError,
        lastCountsJson: connectorSyncStates.lastCountsJson,
      })
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, ctx.principal.orgId),
          connectedStates(ctx.principal.orgId, mydataEnabled),
        ),
      )
      // myDATA first, so a long mailbox list never pushes it out of the cap.
      .orderBy(
        sql`${connectorSyncStates.connector} like 'mydata:%' desc`,
        asc(connectorSyncStates.connector),
      )
      .limit(MAX_ROWS);
    const [mailbox] = await db
      .select({ id: mailboxAccounts.id })
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, ctx.principal.orgId))
      .limit(1);

    const connectors: SyncConnector[] = [];
    for (const row of rows) {
      const c = normalizeConnectorRow(row, now);
      if (c) connectors.push(c);
    }
    // A configured connector that has not run yet has no row.
    if (mydataEnabled) {
      for (const kind of ["mydata_received", "mydata_transmitted"] as const) {
        if (!connectors.some((c) => c.kind === kind)) {
          connectors.push(neverSyncedConnector(kind));
        }
      }
    }
    // A mailbox that has not started a run yet has no row either.
    if (mailbox && !rows.some((r) => r.connector === `mailbox:${mailbox.id}`)) {
      connectors.push(neverSyncedConnector("mailbox"));
    }
    connectors.sort((a, b) => a.kind.localeCompare(b.kind));

    const caveats: CaveatCode[] = await syncCaveats(ctx, mydataEnabled);

    const successes = connectors
      .map((c) => c.lastSuccessAt)
      .filter((s): s is string => s !== null)
      .sort();
    return {
      connectors,
      summary: {
        configured: connectors.length,
        neverSynced: connectors.filter((c) => c.state === "never_synced")
          .length,
        withErrors: connectors.filter((c) => c.state === "error").length,
        oldestSuccess: successes[0] ?? null,
      },
      meta: await buildMeta(ctx, REVENUE_BASIS, [], 0, caveats),
    };
  },
});
