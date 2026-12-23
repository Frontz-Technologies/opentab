import type { Db } from "@opentab/db";
import { auditEvents, type NewAuditEvent } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import type { Capability } from "./define";
import type { ExecutionContext } from "./context";
import { hashInput } from "./input-hash";
import { isValidKey } from "./idempotency";
import { scopeFor } from "./scope";

const log = createLogger("capabilities");

const idOf = (value: unknown): string | null => {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
};

/**
 * The row of one attempt. It holds who, what, where and how it ended, never
 * the input, the output or an error message: only a keyed hash of the input,
 * and none for a command whose input holds a secret.
 */
export function auditRow(
  def: Capability,
  ctx: ExecutionContext,
  e: { outcome: string; input?: unknown; output?: unknown },
): NewAuditEvent {
  const key = ctx.idempotencyKey;
  return {
    orgId: ctx.principal.orgId,
    actorKind: ctx.actor.kind,
    userId: ctx.principal.userId ?? null,
    mcpClientId: ctx.actor.kind === "mcp_client" ? ctx.actor.clientId : null,
    channel: ctx.channel,
    capability: def.name,
    entity: def.entity,
    entityId:
      idOf(e.input) ?? (def.operation === "create" ? idOf(e.output) : null),
    inputHash:
      e.input === undefined || def.secretInput ? null : hashInput(e.input),
    outcome: e.outcome,
    approvalId: ctx.approvalId,
    idempotencyKey: key && isValidKey(key) ? key : null,
    traceId: ctx.traceId,
  };
}

/** In the command's own transaction: a failure here rolls the command back. */
export async function recordOk(
  db: Db,
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
  output: unknown,
) {
  await db
    .insert(auditEvents)
    .values(auditRow(def, ctx, { outcome: "ok", input, output }));
}

/**
 * After the command's scope has ended, in a transaction of its own. A failure
 * is logged and never hides the refusal the caller gets.
 */
export async function recordRefusal(
  def: Capability,
  ctx: ExecutionContext,
  code: string,
  input?: unknown,
) {
  try {
    const row = auditRow(def, ctx, { outcome: code, input });
    await scopeFor(ctx).inOrg((db) => db.insert(auditEvents).values(row));
  } catch {
    log.error("audit row not written", {
      errorCode: "capability.audit_failed",
      capability: def.name,
      orgId: ctx.principal.orgId,
      channel: ctx.channel,
      code,
    });
  }
}
