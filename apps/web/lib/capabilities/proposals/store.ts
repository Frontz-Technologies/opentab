import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { oauthClient, proposals } from "@opentab/db/schema";
import { urlHost } from "@/lib/mcp";
import { sanitizeUntrusted } from "@/lib/security";
import type { ExecutionContext } from "../core/context";
import { visibleDiff, type Diff } from "../core/diff";

/** Input plus diff may not pass this: a cut card would hide a change. */
export const MAX_PROPOSAL_BYTES = 32 * 1024;

const byteLength = (s: string) => Buffer.byteLength(s);

/** jsonb orders keys by length, then bytes, and prints `": "` and `", "`. */
const byKey = (a: string, b: string) =>
  byteLength(a) - byteLength(b) ||
  Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The text PostgreSQL prints for a jsonb value; undefined when jsonb cannot hold it. */
function jsonbText(v: unknown): string | undefined {
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") {
    // jsonb prints every digit where JavaScript prints an exponent: no match, no size.
    const text = String(v);
    return Number.isFinite(v) && !text.includes("e") ? text : undefined;
  }
  if (typeof v === "string") {
    return v.isWellFormed() && !v.includes("\u0000")
      ? JSON.stringify(v)
      : undefined;
  }
  if (Array.isArray(v)) {
    const parts = v.map((x) => jsonbText(x === undefined ? null : x));
    return parts.includes(undefined) ? undefined : `[${parts.join(", ")}]`;
  }
  if (typeof v !== "object") return undefined;
  const parts: string[] = [];
  const entries = Object.entries(v).filter(([, x]) => x !== undefined);
  for (const [key, x] of entries.sort(([a], [b]) => byKey(a, b))) {
    const k = jsonbText(key);
    const t = jsonbText(x);
    if (k === undefined || t === undefined) return undefined;
    parts.push(`${k}: ${t}`);
  }
  return `{${parts.join(", ")}}`;
}

/**
 * The table's size check (`proposal_size_check`) for these values: the larger
 * of input and edited input, plus the diff, as jsonb text. Undefined when
 * jsonb cannot store a value (a lone surrogate, a NUL character).
 */
export function proposalBytes(v: {
  input: unknown;
  editedInput?: unknown;
  diff: unknown;
}): number | undefined {
  const input = jsonbText(v.input);
  const edited = v.editedInput == null ? "" : jsonbText(v.editedInput);
  const diff = jsonbText(v.diff);
  if (input === undefined || edited === undefined || diff === undefined) {
    return undefined;
  }
  return Math.max(byteLength(input), byteLength(edited)) + byteLength(diff);
}

export type ProposalStatus =
  "pending" | "done" | "rejected" | "withdrawn" | "expired";

export type ProposalRow = typeof proposals.$inferSelect & {
  expired: boolean;
  /** The MCP client's own name, as it registered it; read only by `readRow`. */
  clientName?: string | null;
};

/** No fact has this name: a stored diff with it only says "too large to show". */
const TOO_LARGE_KEY = "$tooLarge";

/** What an MCP proposal stores when its real diff does not fit the table. */
export const tooLargeDiff = (): Diff => ({
  [TOO_LARGE_KEY]: { before: null, after: true },
});

export const isTooLarge = (diff: unknown): boolean =>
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
  /** The host of the app's client id, whole and as it is; the app cannot choose it. Show it before the name. */
  clientHost: string | null;
  /** False when the client id is no URL: its text is only cleaned and nothing vouches for it. */
  clientHostVerified: boolean;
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

/** Open: pending and not past its expiry, from a connected app, for this user. */
const openMcp = (ctx: ExecutionContext) =>
  and(
    eq(proposals.orgId, ctx.principal.orgId),
    eq(proposals.userId, ctx.principal.userId),
    eq(proposals.channel, "mcp"),
    eq(proposals.status, "pending"),
    sql`${proposals.expiresAt} > now()`,
  );

/** The open proposals of connected apps for this user, newest first; chat proposals never. */
export async function listOpenMcp(
  db: Db,
  ctx: ExecutionContext,
  limit: number,
): Promise<{ id: string; clientId: string }[]> {
  const rows = await db
    .select({ id: proposals.id, clientId: proposals.mcpClientId })
    .from(proposals)
    .where(openMcp(ctx))
    .orderBy(desc(proposals.createdAt), desc(proposals.id))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, clientId: r.clientId ?? "" }));
}

/** How many are open, counted in the database and not from a page of rows. */
export async function countOpenMcp(
  db: Db,
  ctx: ExecutionContext,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(proposals)
    .where(openMcp(ctx));
  return row?.n ?? 0;
}

const SQL_NOW_PLUS_7_DAYS = sql`now() + interval '7 days'`;

export async function insertRow(
  db: Db,
  ctx: ExecutionContext,
  v: { capability: string; input: unknown; diff: Diff },
): Promise<{ id: string; revision: number }> {
  const actor = ctx.actor;
  const [row] = await db
    .insert(proposals)
    .values({
      orgId: ctx.principal.orgId,
      userId: ctx.principal.userId,
      channel: ctx.channel,
      actorKind: actor.kind === "mcp_client" ? "mcp_client" : "agent",
      threadId: actor.kind === "agent" ? actor.threadId : null,
      mcpClientId: actor.kind === "mcp_client" ? actor.clientId : null,
      capability: v.capability,
      recordId: (v.input as { id?: unknown })?.id
        ? String((v.input as { id: unknown }).id)
        : null,
      input: v.input,
      diff: v.diff,
      expiresAt: SQL_NOW_PLUS_7_DAYS as unknown as Date,
    })
    .returning({ id: proposals.id, revision: proposals.revision });
  return row;
}

/** A pending, unexpired row of this user at this revision; its new content. */
export async function replaceContent(
  db: Db,
  ctx: ExecutionContext,
  row: { id: string; revision: number },
  v: { editedInput?: unknown; diff: Diff },
): Promise<number | undefined> {
  const [done] = await db
    .update(proposals)
    .set({
      ...(v.editedInput === undefined ? {} : { editedInput: v.editedInput }),
      diff: v.diff,
      revision: row.revision + 1,
      error: null,
    })
    .where(
      and(
        mine(ctx, row.id),
        eq(proposals.revision, row.revision),
        eq(proposals.status, "pending"),
        sql`${proposals.expiresAt} > now()`,
      ),
    )
    .returning({ revision: proposals.revision });
  return done?.revision;
}

/**
 * Keeps the card open with the code of a failed run. Only the pending row of
 * the revision that ran: a row decided or edited meanwhile stays as it is.
 */
export async function markError(
  db: Db,
  ctx: ExecutionContext,
  row: { id: string; revision: number },
  code: string,
) {
  await db
    .update(proposals)
    .set({ error: code })
    .where(
      and(
        mine(ctx, row.id),
        eq(proposals.revision, row.revision),
        eq(proposals.status, "pending"),
      ),
    );
}

/** A follow-up step failed after this run's own commit: the row is done and says so. */
export async function markDoneError(
  db: Db,
  ctx: ExecutionContext,
  id: string,
  code: string,
) {
  await db
    .update(proposals)
    .set({ error: code })
    .where(and(mine(ctx, id), eq(proposals.status, "done")));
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

/** The host of a client id, whole; for an id that is no URL, its cleaned text, unverified. */
function hostOf(clientId: string | null): {
  host: string | null;
  verified: boolean;
} {
  if (!clientId) return { host: null, verified: false };
  const host = urlHost(clientId);
  if (host) return { host, verified: true };
  return { host: sanitizeUntrusted(clientId, 60) || null, verified: false };
}

export function viewOf(row: ProposalRow): ProposalView {
  const client =
    row.channel === "mcp"
      ? hostOf(row.mcpClientId)
      : { host: null, verified: false };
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
    clientHost: client.host,
    clientHostVerified: client.verified,
    diff: visibleDiff(row.diff as Diff),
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
        message:
          "The user approved it and it is done. Do not propose it again.",
        input: view.input,
        editedByUser: view.edited,
        ...(view.error ? { error: view.error } : {}),
      };
    default:
      return { status: "pending" };
  }
}
