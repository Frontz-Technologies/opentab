import type { Db } from "@opentab/db";
import { auditEvents, type NewAuditEvent } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import type { AuditRef, Capability } from "./define";
import type { ExecutionContext } from "./context";
import { sqlStateOf } from "./failure";
import { hashInput } from "./input-hash";
import { isValidKey } from "./idempotency";
import { scopeFor } from "./scope";

const log = createLogger("capabilities");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idOf = (value: unknown): string | null => {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof id === "string" && UUID.test(id) ? id : null;
};

/** What the row of a call names; an unfinished `audit` call names no record. Null: no row. */
export function auditRefOf(
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
  output: unknown,
): AuditRef | null {
  if (!def.audit) {
    const id =
      idOf(input) ?? (def.operation === "create" ? idOf(output) : null);
    return { entityId: id };
  }
  if (output === undefined) {
    const named = input === undefined ? undefined : def.refused?.(input);
    return named ?? { entityId: null };
  }
  const ref = def.audit(input, output);
  if (!ref && ctx.channel !== "job") {
    throw new Error(`${def.name}: only a job call may skip its audit row`);
  }
  return ref;
}

/**
 * The row of one attempt. It holds who, what, where and how it ended, never
 * the input, the output or an error message: only a keyed hash of the input,
 * and none for a command whose input holds a secret.
 */
function auditRow(
  def: Capability,
  ctx: ExecutionContext,
  ref: AuditRef,
  e: { outcome: string; input?: unknown },
): NewAuditEvent {
  const key = ctx.idempotencyKey;
  return {
    orgId: ctx.principal.orgId,
    actorKind: ctx.actor.kind,
    userId: ctx.principal.userId ?? null,
    mcpClientId: ctx.actor.kind === "mcp_client" ? ctx.actor.clientId : null,
    channel: ctx.channel,
    capability: def.name,
    entity: ref.entity ?? def.entity,
    entityId: ref.entityId,
    causeJob: ctx.actor.kind === "system" ? ctx.actor.job : null,
    causeInboxItemId:
      ref.inboxItemId ??
      (e.input === undefined ? null : (def.cause?.(e.input) ?? null)),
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
  const ref = auditRefOf(def, ctx, input, output);
  if (!ref) return;
  await db
    .insert(auditEvents)
    .values(auditRow(def, ctx, ref, { outcome: "ok", input }));
}

/**
 * After the command's scope has ended, in a transaction of its own. A failure
 * is logged and never hides the refusal the caller gets.
 */
export async function recordRefusal(
  def: Capability,
  ctx: ExecutionContext,
  code: string,
  seen: { input?: unknown; output?: unknown } = {},
) {
  try {
    const ref = auditRefOf(def, ctx, seen.input, seen.output);
    const row = auditRow(def, ctx, ref ?? { entityId: null }, {
      outcome: code,
      input: seen.input,
    });
    await scopeFor(ctx).inOrg((db) => db.insert(auditEvents).values(row));
  } catch (e) {
    log.error("audit row not written", {
      errorName: e instanceof Error ? e.name : typeof e,
      sqlState: sqlStateOf(e),
      errorCode: "capability.audit_failed",
      capability: def.name,
      orgId: ctx.principal.orgId,
      channel: ctx.channel,
      code,
    });
  }
}
