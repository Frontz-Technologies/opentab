import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { proposals } from "@opentab/db/schema";
import { policy } from "../proposals/policy";
import type { Capability } from "./define";
import type { ExecutionContext } from "./context";
import { CapabilityError, type CapabilityResult } from "./errors";
import { fail } from "./failure";
import { hashInput } from "./input-hash";

const OWN_ACTOR = {
  web: "user",
  agent: "agent",
  mcp: "mcp_client",
  job: "system",
} as const;

/** A channel runs only with its own kind of actor; `system` is the job's role and no other's. */
export function actorMatchesChannel(ctx: ExecutionContext): boolean {
  return (
    OWN_ACTOR[ctx.channel] === ctx.actor.kind &&
    (ctx.principal.role === "system") === (ctx.channel === "job") &&
    (ctx.principal.userId === null) === (ctx.channel === "job")
  );
}

/**
 * A write on agent or MCP that is not a dry run needs an approved proposal:
 * the context names it, and `claimProposal` takes it in the command's own
 * transaction. Web forms and jobs are not covered.
 */
export function approvalRule(
  def: Capability,
  ctx: ExecutionContext,
): CapabilityResult<never> | undefined {
  if (!def.facts) {
    return fail(
      {
        code: "forbidden",
        message: `${def.name} cannot show what it changes, so it cannot be proposed.`,
      },
      { def, ctx },
    );
  }
  if (
    ctx.approvalId &&
    typeof ctx.approvalRevision === "number" &&
    (ctx.approvalBy === "user" || ctx.approvalBy === "auto")
  ) {
    return undefined;
  }
  return fail(
    {
      code: "forbidden",
      message: `${def.name} needs an approved proposal. Propose it and wait for the user.`,
    },
    { def, ctx },
  );
}

/**
 * Claims the proposal inside the command's transaction: pending, not expired,
 * the revision the user saw, for this user, capability and channel. No row
 * means nothing runs. The claim commits with the write and its audit row, or
 * rolls back with them, so a proposal runs at most once. An Auto claim asks
 * the policy again and refuses what only a user may decide. Returns the diff
 * the user saw.
 */
export async function claimProposal(
  db: Db,
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
) {
  const by = ctx.approvalBy;
  checkDecision(def, ctx);
  const where = openWhere(def, ctx);
  if (!where) {
    throw new CapabilityError(
      "forbidden",
      `${def.name} cannot be approved for this actor.`,
    );
  }
  const [claimed] = await db
    .update(proposals)
    .set({ status: "done", decidedBy: by, decidedAt: sql`now()`, error: null })
    .where(where)
    .returning({
      input: proposals.input,
      editedInput: proposals.editedInput,
      diff: proposals.diff,
    });
  if (!claimed) {
    throw new CapabilityError(
      "conflict",
      "This proposal is not open any more, or it changed. Ask the user again.",
    );
  }
  // The approval covers exactly what the user saw: a different input rolls back.
  if (!sameInput(def, claimed.editedInput ?? claimed.input, input)) {
    throw new CapabilityError(
      "conflict",
      "The input differs from the approved proposal. Ask the user again.",
    );
  }
  return { diff: claimed.diff };
}

/** An Auto approval of what only a user may decide is refused. */
export function checkDecision(def: Capability, ctx: ExecutionContext) {
  const decision = policy({
    risk: def.risk,
    mode: ctx.approvalMode,
    channel: ctx.channel,
  });
  if (
    decision === "refuse" ||
    (ctx.approvalBy === "auto" && decision !== "run")
  ) {
    throw new CapabilityError(
      "forbidden",
      `${def.name} cannot run without the user's decision.`,
    );
  }
}

/** The stored input and the one to run are the same input. */
function sameInput(def: Capability, stored: unknown, input: unknown) {
  const parsed = def.input.safeParse(stored);
  return parsed.success && hashInput(parsed.data) === hashInput(input);
}

/** The open proposal this context names, or undefined for an actor that has none. */
function openWhere(def: Capability, ctx: ExecutionContext) {
  const userId = ctx.principal.userId;
  const who = actorMatch(ctx);
  if (!who || !userId) return undefined;
  return and(
    eq(proposals.id, ctx.approvalId ?? ""),
    eq(proposals.orgId, ctx.principal.orgId),
    eq(proposals.userId, userId),
    eq(proposals.capability, def.name),
    eq(proposals.channel, ctx.channel),
    who,
    eq(proposals.revision, ctx.approvalRevision ?? -1),
    eq(proposals.status, "pending"),
    gt(proposals.expiresAt, sql`now()`),
  );
}

/** Read-only: whether the claim would find its row now. A look before an outside call. */
export async function proposalIsOpen(
  db: Db,
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
): Promise<boolean> {
  const where = openWhere(def, ctx);
  if (!where) return false;
  const [row] = await db
    .select({ input: proposals.input, editedInput: proposals.editedInput })
    .from(proposals)
    .where(where)
    .limit(1);
  return !!row && sameInput(def, row.editedInput ?? row.input, input);
}

/** Who asked: the agent's thread, or the MCP client. Any other actor has no proposal. */
function actorMatch(ctx: ExecutionContext) {
  const a = ctx.actor;
  if (a.kind === "agent") {
    return and(
      eq(proposals.actorKind, "agent"),
      sql`${proposals.threadId} is not distinct from ${a.threadId}`,
      isNull(proposals.mcpClientId),
    );
  }
  if (a.kind === "mcp_client") {
    return and(
      eq(proposals.actorKind, "mcp_client"),
      eq(proposals.mcpClientId, a.clientId),
    );
  }
  return undefined;
}
