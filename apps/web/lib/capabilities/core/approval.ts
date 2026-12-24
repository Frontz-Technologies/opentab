import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { proposals } from "@opentab/db/schema";
import { policy } from "../proposals/policy";
import type { Capability } from "./define";
import type { ExecutionContext } from "./context";
import { CapabilityError, type CapabilityResult } from "./errors";
import { fail } from "./failure";

/**
 * A write on agent or MCP that is not a dry run needs an approved proposal:
 * the context names it, and `claimProposal` takes it in the command's own
 * transaction. Web forms and jobs are not covered; a job calls `propose`.
 */
export function approvalRule(
  def: Capability,
  ctx: ExecutionContext,
): CapabilityResult<never> | undefined {
  if (
    ctx.approvalId &&
    ctx.approvalRevision !== null &&
    ctx.approvalBy !== null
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
 * the policy again and refuses what only a user may decide.
 */
export async function claimProposal(
  db: Db,
  def: Capability,
  ctx: ExecutionContext,
) {
  const by = ctx.approvalBy;
  const decision = policy({
    risk: def.risk,
    mode: ctx.approvalMode,
    channel: ctx.channel,
  });
  if (decision === "refuse" || (by === "auto" && decision !== "run")) {
    throw new CapabilityError(
      "forbidden",
      `${def.name} cannot run without the user's decision.`,
    );
  }
  const userId = ctx.principal.userId;
  const [claimed] = userId
    ? await db
        .update(proposals)
        .set({ status: "done", decidedBy: by, decidedAt: sql`now()` })
        .where(
          and(
            eq(proposals.id, ctx.approvalId ?? ""),
            eq(proposals.orgId, ctx.principal.orgId),
            eq(proposals.userId, userId),
            eq(proposals.capability, def.name),
            eq(proposals.channel, ctx.channel),
            eq(proposals.revision, ctx.approvalRevision ?? -1),
            eq(proposals.status, "pending"),
            gt(proposals.expiresAt, sql`now()`),
          ),
        )
        .returning({ id: proposals.id })
    : [];
  if (!claimed) {
    throw new CapabilityError(
      "conflict",
      "This proposal is not open any more, or it changed. Ask the user again.",
    );
  }
}
