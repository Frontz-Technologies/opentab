import { and, eq, getTableColumns, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { oauthClient, proposals } from "@opentab/db/schema";
import { sanitizeUntrusted } from "@/lib/security";
import type { ExecutionContext } from "../core/context";
import type { Diff } from "../core/diff";

export type ProposalStatus =
  "pending" | "done" | "rejected" | "withdrawn" | "expired";

export type ProposalRow = typeof proposals.$inferSelect & {
  expired: boolean;
  /** The MCP client's own name, as it registered it; read only by `readRow`. */
  clientName?: string | null;
};

/** No fact has this name: a stored diff with it only says "too large to show". */
const TOO_LARGE_KEY = "$tooLarge";

const isTooLarge = (diff: unknown): boolean =>
  typeof diff === "object" &&
  diff !== null &&
  Object.hasOwn(diff, TOO_LARGE_KEY);

export type ProposalView = {
  id: string;
  capability: string;
  status: ProposalStatus;
  revision: number;
  /** Who asked: the assistant of a chat, or an app connected over MCP. */
  channel: "agent" | "mcp";
  /** The connected app's name, cleaned; null for the chat or an app without one. */
  clientName: string | null;
  diff: Diff;
  /** The change is too large to show, so it cannot be approved. */
  tooLarge: boolean;
  input: unknown;
  /** Fields the user changed from what was proposed. */
  edited: string[];
  note: string | null;
  error: string | null;
};

const mine = (ctx: ExecutionContext, id: string) =>
  and(
    eq(proposals.id, id),
    eq(proposals.orgId, ctx.principal.orgId),
    eq(proposals.userId, ctx.principal.userId),
  );

/** One proposal of this user and organisation; no other row is ever visible. */
export async function readRow(
  db: Db,
  ctx: ExecutionContext,
  id: string,
): Promise<ProposalRow | undefined> {
  const [row] = await db
    .select({
      ...getTableColumns(proposals),
      expired: sql<boolean>`${proposals.expiresAt} <= now()`,
      clientName: oauthClient.name,
    })
    .from(proposals)
    .leftJoin(oauthClient, eq(oauthClient.clientId, proposals.mcpClientId))
    .where(mine(ctx, id));
  return row;
}

/** A new user message in a thread withdraws what is still open there. */
export async function withdrawRows(
  db: Db,
  ctx: ExecutionContext,
  threadId: string,
): Promise<number> {
  const rows = await db
    .update(proposals)
    .set({ status: "withdrawn", decidedAt: sql`now()` })
    .where(
      and(
        eq(proposals.orgId, ctx.principal.orgId),
        eq(proposals.userId, ctx.principal.userId),
        eq(proposals.threadId, threadId),
        eq(proposals.status, "pending"),
      ),
    )
    .returning({ id: proposals.id });
  return rows.length;
}

export async function rejectRow(
  db: Db,
  ctx: ExecutionContext,
  id: string,
  note: string | null,
) {
  const [row] = await db
    .update(proposals)
    .set({
      status: "rejected",
      decidedBy: "user",
      decidedAt: sql`now()`,
      note,
    })
    .where(
      and(
        mine(ctx, id),
        eq(proposals.status, "pending"),
        sql`${proposals.expiresAt} > now()`,
      ),
    )
    .returning({ id: proposals.id });
  return row;
}

const keysChanged = (a: unknown, b: unknown): string[] => {
  const x = (a ?? {}) as Record<string, unknown>;
  const y = (b ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])]
    .filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
    .sort();
};

export function viewOf(row: ProposalRow): ProposalView {
  return {
    id: row.id,
    capability: row.capability,
    status:
      row.status === "pending" && row.expired
        ? "expired"
        : (row.status as ProposalStatus),
    revision: row.revision,
    channel: row.channel === "mcp" ? "mcp" : "agent",
    // The name comes from the app's own registration: untrusted text.
    clientName:
      row.channel === "mcp"
        ? sanitizeUntrusted(row.clientName ?? "", 60) || null
        : null,
    diff: row.diff as Diff,
    tooLarge: isTooLarge(row.diff),
    input: row.editedInput ?? row.input,
    edited: row.editedInput ? keysChanged(row.input, row.editedInput) : [],
    note: row.note,
    error: row.error,
  };
}

/** What the model reads once the user has answered. */
export function outcomeOf(view: ProposalView) {
  switch (view.status) {
    case "rejected":
      return { status: "rejected", note: view.note };
    case "withdrawn":
      return {
        status: "withdrawn",
        message: "The user wrote a new message instead. Nothing was changed.",
      };
    case "expired":
      return { status: "expired", message: "Nothing was changed. Ask again." };
    case "done":
      return {
        status: "done",
        input: view.input,
        editedByUser: view.edited,
        ...(view.error ? { error: view.error } : {}),
      };
    default:
      return { status: "pending" };
  }
}
