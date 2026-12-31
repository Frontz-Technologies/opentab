import { z } from "zod";
import type { Db } from "@opentab/db";
import { actorMatchesChannel } from "../core/approval";
import type { ExecutionContext } from "../core/context";
import { changesNothing, sameDiff, visibleDiff, type Diff } from "../core/diff";
import { CapabilityError, type CapabilityErrorDto } from "../core/errors";
import { createExecutor } from "../core/executor";
import { sqlStateOf } from "../core/failure";
import type { Registry } from "../core/registry";
import { scopeFor } from "../core/scope";
import { createLogger } from "@/lib/logging";
import { isMcpEnabled } from "@/lib/mcp";
import { offered } from "../tools/offered";
import { policy } from "./policy";
import {
  MAX_PROPOSAL_BYTES,
  insertRow,
  isTooLarge,
  markDoneError,
  markError,
  proposalBytes,
  readRow,
  replaceContent,
  tooLargeDiff,
  viewOf,
  withdrawRows,
  type ProposalRow,
} from "./store";

type Execute = ReturnType<typeof createExecutor>;

const log = createLogger("proposals");

export type Outcome =
  | { status: "done"; data?: unknown; error?: string }
  | { status: "pending"; id: string; revision: number; diff: Diff }
  | { status: "edited"; revision: number; diff: Diff }
  /** `documentChanged`: only a field the card never shows differs from what was approved. */
  | {
      status: "changed";
      revision: number;
      diff: Diff;
      documentChanged?: true;
    }
  | { status: "failed"; error: CapabilityErrorDto }
  | { status: "closed"; state: "done" | "rejected" | "withdrawn" | "expired" }
  /** The diff did not fit the table (MCP only): nothing shown, so nothing runs. */
  | { status: "too_large" }
  | { status: "not_found" };

const isUuid = (id: string) => z.uuid().safeParse(id).success;

const refused = (code: CapabilityErrorDto["code"], message: string) =>
  ({ status: "failed", error: { code, message } }) as const;

const onlyUser = refused("forbidden", "Only the user decides on a proposal.");

/** Web with a user as the actor; `contextOf` swaps the actor, so ask before it. */
const decidedByUser = (ctx: ExecutionContext) =>
  ctx.channel === "web" && actorMatchesChannel(ctx);

/** A proposal on the same channel and actor as the agent or client that made it. */
function contextOf(
  ctx: ExecutionContext,
  row: ProposalRow,
  by: "user" | "auto",
  revision: number,
): ExecutionContext {
  return {
    ...ctx,
    channel: row.channel as ExecutionContext["channel"],
    actor:
      row.actorKind === "mcp_client"
        ? { kind: "mcp_client", clientId: row.mcpClientId ?? "" }
        : { kind: "agent", threadId: row.threadId },
    approvalId: row.id,
    approvalRevision: revision,
    approvalBy: by,
    idempotencyKey: `proposal:${row.id}`,
  };
}

/**
 * An MCP client is refused on the size of its own input only, before the dry run, so a
 * refusal never depends on stored values. Ordinary stored values fit beside it.
 */
const MCP_INPUT_BYTES = 16 * 1024;

/** The one answer for an MCP input that is too large; the reason stays in the log. */
const notHere = (name: string) =>
  ({
    code: "unavailable",
    message: `${name} is not available here.`,
  }) as CapabilityErrorDto;

/** Why the stored content would not fit the table, or undefined when it fits. */
function sizeError(held: {
  input: unknown;
  editedInput?: unknown;
  diff: Diff;
}): CapabilityErrorDto | undefined {
  const bytes = proposalBytes(held);
  if (bytes === undefined) {
    return {
      code: "invalid_input",
      message: "This change holds text that cannot be stored.",
    };
  }
  return bytes > MAX_PROPOSAL_BYTES
    ? {
        code: "invalid_input",
        message: "This change is too large to propose. Split it.",
      }
    : undefined;
}

/**
 * A new record with more lines than its card lists: approving it would book
 * unseen ones. A new record that lists lines without their count is refused too.
 */
function hidesNewLines(diff: Diff): boolean {
  const keys = Object.keys(diff);
  const count = diff.lineCount;
  if (!count) {
    return (
      keys.some((k) => k.startsWith("lines.")) &&
      Object.values(diff).every((d) => d.before === null)
    );
  }
  const listed = keys.filter((k) => /^lines\.\d+\.name$/.test(k));
  return count.before === null && !(Number(count.after) <= listed.length);
}

/**
 * A dry run of the input: its diff, or why it cannot be proposed. `fromClient`
 * is true only while an MCP client proposes: its rules (one answer, a marker,
 * an empty diff stored) must not hold for the person who edits the card.
 */
async function preview(
  execute: Execute,
  ctx: ExecutionContext,
  name: string,
  input: unknown,
  held: { input: unknown; editedInput?: unknown },
  fromClient: boolean,
) {
  const mcp = fromClient;
  if (mcp) {
    const own = proposalBytes({ ...held, diff: {} });
    if (own === undefined || own > MCP_INPUT_BYTES) {
      log.warn("mcp proposal refused", {
        errorCode: "proposal.mcp_input_size",
      });
      return { error: notHere(name) };
    }
  }
  let diff: Diff | undefined;
  const r = await execute(name, input, ctx, {
    dryRun: true,
    onDiff: (d) => (diff = d),
  });
  if (!r.ok) return { error: r.error };
  // Nothing to approve: the in-app chat refuses an empty card. An MCP client
  // gets a stored proposal and the same answer, or it could probe stored values.
  const shown = diff ?? {};
  if (changesNothing(shown) && !fromClient) {
    return {
      error: {
        code: "invalid_input",
        message: "This change would not change anything.",
      } as CapabilityErrorDto,
    };
  }
  if (hidesNewLines(shown)) {
    return {
      error: {
        code: "invalid_input",
        message:
          "The card cannot show every line of this new record. Split it.",
      } as CapabilityErrorDto,
    };
  }
  const error = sizeError({ ...held, diff: shown });
  if (error && mcp) {
    // Stored all the same, with a marker: the client's answer never depends on stored values.
    log.warn("mcp diff too large", { errorCode: "proposal.mcp_diff_size" });
    return { diff: tooLargeDiff() };
  }
  return error ? { error } : { diff: shown };
}

/** A store failure: logged by its code only, since the database text holds the parameters. */
class StoreFailed extends Error {}

const storeFailed = refused(
  "internal",
  "The proposal could not be saved. Try again.",
);

const closed = (row: ProposalRow): Outcome => ({
  status: "closed",
  state: viewOf(row).status as "done" | "rejected" | "withdrawn" | "expired",
});
const changed = (row: ProposalRow): Outcome => ({
  status: "changed",
  revision: row.revision,
  diff: row.diff as Diff,
});

/** What a lost update leaves: the row as it is now, read again. */
const current = (row: ProposalRow | undefined): Outcome =>
  !row
    ? { status: "not_found" }
    : row.status !== "pending" || row.expired
      ? closed(row)
      : changed(row);

/** The store, inside the tenant scope; any failure becomes a `StoreFailed`. */
const inScope =
  (ctx: ExecutionContext) =>
  async <T>(fn: (db: Db) => Promise<T>): Promise<T> => {
    try {
      return await scopeFor(ctx).inOrg(fn);
    } catch (e) {
      log.warn("proposal store failed", {
        errorCode: "capability.proposal_store_failed",
        sqlState: sqlStateOf(e),
        errorName: e instanceof Error ? e.constructor.name : "unknown",
      });
      throw new StoreFailed();
    }
  };

/** What leaves the server shows no hidden fact; the stored diff keeps them. */
const shownOnly = (out: Outcome): Outcome =>
  "diff" in out ? { ...out, diff: visibleDiff(out.diff) } : out;

/** A store failure is a typed answer; nothing of the database text leaves. */
const guard =
  <A extends unknown[]>(fn: (...a: A) => Promise<Outcome>) =>
  async (...a: A): Promise<Outcome> => {
    try {
      return shownOnly(await fn(...a));
    } catch (e) {
      if (e instanceof StoreFailed) return storeFailed;
      throw e;
    }
  };

async function runRow(
  registry: Registry,
  execute: Execute,
  ctx: ExecutionContext,
  id: string,
  revision: number,
  by: "user" | "auto",
): Promise<Outcome> {
  const row = await inScope(ctx)((db) => readRow(db, ctx, id));
  if (!row) return { status: "not_found" };
  if (row.status !== "pending" || row.expired) return closed(row);
  // Connected apps are switched off: what one asked for stays unanswered.
  if (row.channel === "mcp" && !isMcpEnabled()) return { status: "not_found" };
  if (row.revision !== revision) return changed(row);
  // What was never shown never runs.
  if (isTooLarge(row.diff)) return { status: "too_large" };
  const rowCtx = contextOf(ctx, row, by, revision);
  const def = registry.get(row.capability);
  if (!def || !offered(rowCtx, def, { proposal: true })) {
    return refused("forbidden", "You cannot approve this any more.");
  }
  const seen: { newDiff?: Diff; committed: boolean } = { committed: false };
  const r = await execute(
    row.capability,
    row.editedInput ?? row.input,
    rowCtx,
    {
      onDiff: (d, c) => {
        if (c) seen.newDiff = d;
      },
      onCommit: () => {
        seen.committed = true;
      },
    },
  );
  if (r.ok) return { status: "done", data: r.data };
  return afterFailure(ctx, row, r, seen);
}

/** What a failed `execute` leaves: the row is told only while it is still the same pending revision. */
async function afterFailure(
  ctx: ExecutionContext,
  row: ProposalRow,
  r: { error: CapabilityErrorDto },
  seen: { newDiff?: Diff; committed: boolean },
): Promise<Outcome> {
  const id = row.id;
  // The write is in: only a follow-up step failed. Never a failure, never "repeat".
  if (seen.committed) {
    await inScope(ctx)((db) => markDoneError(db, ctx, id, r.error.code)).catch(
      () => undefined,
    );
    return { status: "done", error: r.error.code };
  }
  if (seen.newDiff) {
    const diff = seen.newDiff;
    // The new diff must fit the table too; the card stays as it was.
    const tooLarge = sizeError({
      input: row.input,
      editedInput: row.editedInput,
      diff,
    });
    if (tooLarge) return { status: "failed", error: tooLarge };
    const next = await inScope(ctx)((db) =>
      replaceContent(db, ctx, row, { diff }),
    );
    if (next) {
      const onlyHidden = sameDiff(
        visibleDiff(row.diff as Diff),
        visibleDiff(diff),
      );
      return {
        status: "changed",
        revision: next,
        diff,
        ...(onlyHidden && { documentChanged: true as const }),
      };
    }
    return current(await inScope(ctx)((db) => readRow(db, ctx, id)));
  }
  const after = await inScope(ctx)(async (db: Db) => {
    await markError(db, ctx, row, r.error.code);
    return readRow(db, ctx, id);
  });
  // Another call decided or edited the row meanwhile: report that, not this error.
  if (
    !after ||
    after.status !== "pending" ||
    after.expired ||
    after.revision !== row.revision
  ) {
    return current(after);
  }
  return { status: "failed", error: r.error };
}

/** A new user message in a thread withdraws what is still open there. A store failure is a typed error. */
export async function withdrawOpen(
  ctx: ExecutionContext,
  threadId: string,
): Promise<number> {
  try {
    return await inScope(ctx)((db) => withdrawRows(db, ctx, threadId));
  } catch (e) {
    if (!(e instanceof StoreFailed)) throw e;
    throw new CapabilityError(
      "internal",
      "The open proposals could not be withdrawn. Try again.",
    );
  }
}

/** Proposals over one registry: propose, edit, run. The app binds the real one. */
export function createProposals(registry: Registry) {
  const execute = createExecutor(registry);
  /** Checks a write and stores it for the user, or runs it at once in Auto. */
  async function propose(
    ctx: ExecutionContext,
    name: string,
    input: unknown,
  ): Promise<Outcome> {
    const def = registry.get(name);
    if (
      !def?.facts ||
      def.effect !== "write" ||
      !offered(ctx, def, { proposal: true })
    ) {
      return refused("unavailable", `${name} is not available here.`);
    }
    const decision = policy({
      risk: def.risk,
      mode: ctx.approvalMode,
      channel: ctx.channel,
    });
    if (decision === "refuse") {
      return refused("forbidden", `${name} is not available here.`);
    }
    const shown = await preview(
      execute,
      ctx,
      name,
      input,
      { input },
      ctx.channel === "mcp",
    );
    if (shown.error) return { status: "failed", error: shown.error };
    const row = await inScope(ctx)((db) =>
      insertRow(db, ctx, { capability: name, input, diff: shown.diff }),
    );
    if (decision === "run") {
      return runRow(registry, execute, ctx, row.id, row.revision, "auto");
    }
    // An MCP client never reads the diff back: it holds stored values.
    return {
      status: "pending",
      ...row,
      diff: ctx.channel === "mcp" ? {} : shown.diff,
    };
  }

  /** The user changes proposed fields; the edit is checked again as a dry run. */
  async function editProposal(
    ctx: ExecutionContext,
    v: { id: string; revision: number; input: Record<string, unknown> },
  ): Promise<Outcome> {
    if (!decidedByUser(ctx)) return onlyUser;
    if (!isUuid(v.id)) return { status: "not_found" };
    const row = await inScope(ctx)((db) => readRow(db, ctx, v.id));
    if (!row) return { status: "not_found" };
    if (row.status !== "pending" || row.expired) return closed(row);
    if (row.revision !== v.revision) return changed(row);
    const first = row.input as Record<string, unknown>;
    const extra = Object.keys(v.input).filter((k) => !(k in first));
    if (extra.length || (first.id !== undefined && v.input.id !== first.id)) {
      return refused(
        "invalid_input",
        "Only the proposed fields can be edited.",
      );
    }
    const rowCtx = contextOf(ctx, row, "user", v.revision);
    const def = registry.get(row.capability);
    if (!def || !offered(rowCtx, def, { proposal: true })) {
      return refused("forbidden", "You cannot change this any more.");
    }
    const shown = await preview(
      execute,
      rowCtx,
      row.capability,
      v.input,
      { input: row.input, editedInput: v.input },
      false,
    );
    if (shown.error) return { status: "failed", error: shown.error };
    const revision = await inScope(ctx)((db) =>
      replaceContent(db, ctx, row, {
        editedInput: v.input,
        diff: shown.diff,
      }),
    );
    if (revision) return { status: "edited", revision, diff: shown.diff };
    return current(await inScope(ctx)((db) => readRow(db, ctx, row.id)));
  }

  /**
   * Approve what the user saw. Not a capability: a command cannot run inside a
   * command. The claim, the write and the audit row commit together inside
   * `execute`; a failure leaves the card open with the reason.
   */
  async function runProposal(
    ctx: ExecutionContext,
    v: { id: string; revision: number },
  ): Promise<Outcome> {
    if (!decidedByUser(ctx)) return onlyUser;
    if (!isUuid(v.id)) return { status: "not_found" };
    return runRow(registry, execute, ctx, v.id, v.revision, "user");
  }

  return {
    propose: guard(propose),
    editProposal: guard(editProposal),
    runProposal: guard(runProposal),
  };
}
