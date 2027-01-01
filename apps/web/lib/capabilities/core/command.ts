import { TransactionRollbackError } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { createLogger } from "@/lib/logging";
import { commandScope, inOrg } from "@/lib/tenancy";
import type { Capability } from "./define";
import type { ExecutionContext, HandlerContext, HookScope } from "./context";
import {
  CapabilityError,
  reasonError,
  toErrorDto,
  type CapabilityErrorDto,
  type CapabilityResult,
} from "./errors";
import type { Registry } from "./registry";
import { baseOf, scopeFor } from "./scope";
import {
  errorResult,
  cleanNextActions,
  fail,
  invalidOutput,
  notAvailable,
} from "./failure";
import { auditRefOf } from "./audit";
import { diffOf, sameDiff, type Diff } from "./diff";
import { finish, lookup, replayOf, type KeyId } from "./idempotency";
import { checkDecision, proposalIsOpen } from "./approval";

const log = createLogger("capabilities");

/** What one run carries into the scoped part, and leaves for after the commit. */
export type Pending = {
  /** The result of `def.prepare`, the handler's third argument. */
  prepared?: unknown;
  hooks: { run: (scope: HookScope) => unknown; optional: boolean }[];
  planned?: { value: unknown };
  /** Input and output of a committed command, for `def.revalidate`. */
  committed?: { input: unknown; output: unknown };
  /** An agent or MCP write: its proposal is claimed in the transaction. */
  approved?: true;
  /** The diff the user approved, from the claimed proposal. */
  approvedDiff?: Diff;
  /** The diff this run computed, and whether it differs from the approved one. */
  diff?: Diff;
  changed?: true;
  /** The key of a keyed command that is not a dry run. */
  key?: KeyId;
  /** The call got a stored answer: nothing ran, nothing is audited. */
  replayed?: true;
};

/**
 * Runs the handler on `ctx.db`, which is already the command's transaction.
 * Throws on failure so the transaction rolls back.
 */
export async function runCommand(
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
  pending: Pending,
): Promise<CapabilityResult<unknown>> {
  const hctx: HandlerContext = {
    ...ctx,
    dryRun,
    afterCommit: (run, options) =>
      void pending.hooks.push({ run, optional: !!options?.optional }),
    inOrg: scopeFor(ctx).inOrg,
  };
  // The scope covers the handler, not the checks around it.
  const shown = !!def.facts && (dryRun || !!pending.approvedDiff);
  const before = shown
    ? await commandScope.run({ capability: def.name }, () =>
        def.facts!(hctx, input),
      )
    : {};
  const checked = def.output.safeParse(
    await commandScope.run({ capability: def.name }, () =>
      def.handler(hctx, input, pending.prepared),
    ),
  );
  if (!checked.success) throw invalidOutput(def);
  if (shown) {
    const after = await commandScope.run({ capability: def.name }, () =>
      def.facts!(hctx, input, checked.data, before),
    );
    pending.diff = diffOf(before, after, def.shown);
    // One diff for the card and the run: a difference rolls everything back.
    if (pending.approvedDiff && !sameDiff(pending.diff, pending.approvedDiff)) {
      pending.changed = true;
      throw new CapabilityError(
        "conflict",
        "The record or a setting changed since the user saw this proposal. Nothing was changed; the user is asked again.",
      );
    }
  }
  if (dryRun) {
    pending.planned = { value: checked.data };
    throw new TransactionRollbackError();
  }
  return { ok: true, data: checked.data };
}

/** Logs a failed hook. The message only outside production, as for `internal`. */
function logHookFailure(
  def: Capability,
  ctx: ExecutionContext,
  e: unknown,
  optional: boolean,
) {
  log[optional ? "warn" : "error"]("after-commit hook failed", {
    errorCode: "capability.after_commit_failed",
    capability: def.name,
    orgId: ctx.principal.orgId,
    errorName: e instanceof Error ? e.name : typeof e,
    ...(process.env.NODE_ENV !== "production" && e instanceof Error
      ? { errorMessage: e.message }
      : {}),
  });
}

/**
 * After the commit: each hook runs with no transaction open, and gets an
 * `inOrg` bound to the caller's organisation for its own database work. Every
 * hook runs. The first failure of one that is not optional is returned: any
 * error but a CapabilityError (a lost queue, no REDIS_URL) is `unavailable`,
 * so what did not happen never looks like success.
 */
async function runHooks(
  registry: Registry,
  def: Capability,
  ctx: ExecutionContext,
  hooks: Pending["hooks"],
): Promise<CapabilityErrorDto | undefined> {
  const scope = scopeFor(ctx);
  let first: CapabilityError | undefined;
  for (const { run, optional } of hooks) {
    try {
      await run(scope);
    } catch (e) {
      const known = e instanceof CapabilityError;
      if (optional || !known) logHookFailure(def, ctx, e, optional);
      if (optional) continue;
      first ??= known
        ? e
        : reasonError(
            "unavailable",
            "A service that is needed could not be reached. Try again later.",
            "unavailable",
          );
    }
  }
  return first && cleanNextActions(registry, toErrorDto(first), ctx.channel);
}

/**
 * `def.prepare`, before any transaction; a failure is the call's result. A
 * keyed call looks its key up first: a retry gets the stored answer and never
 * reaches `prepare`. A switched-off capability never reaches the outside call;
 * the availability check runs again inside the scope, which is the real one.
 */
export async function runPrepare(
  registry: Registry,
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
  key?: KeyId,
  approved?: boolean,
): Promise<{ prepared?: unknown } | { ended: CapabilityResult<unknown> }> {
  if (!def.prepare) return {};
  const check = def.isAvailable;
  try {
    // Read-only: a check that writes must not commit before the real one.
    const orgScope = {
      orgId: ctx.principal.orgId,
      userId: ctx.principal.userId,
    };
    const stored =
      check || key || approved
        ? await inOrg(
            orgScope,
            async (db) => {
              const answer = key ? await lookup(db, key) : null;
              if (!answer && check && !(await check({ ...ctx, db }))) {
                throw notAvailable(def);
              }
              // An outside call waits for a proposal that is still open, for
              // this input, and that the policy lets this actor decide.
              if (!answer && approved) checkDecision(def, ctx);
              if (
                !answer &&
                approved &&
                !(await proposalIsOpen(db, def, ctx, input))
              ) {
                throw new CapabilityError(
                  "conflict",
                  "This proposal is not open any more, or it changed. Ask the user again.",
                );
              }
              return answer;
            },
            { base: baseOf(ctx.db), readOnly: true },
          )
        : null;
    if (stored) return { ended: replayOf(stored) };
    return { prepared: await def.prepare(input, ctx.principal.orgId) };
  } catch (e) {
    return { ended: errorResult(registry, e, def, ctx) };
  }
}

/** After the commit: a failing `revalidate` is logged and never fails the call. */
function refreshScreens(def: Capability, committed: Pending["committed"]) {
  try {
    const { input, output } = committed ?? {};
    for (const target of def.revalidate?.(input, output) ?? []) {
      if (typeof target === "string") revalidatePath(target);
      else revalidatePath(target.path, "layout");
    }
  } catch {
    log.warn("revalidate failed", {
      errorCode: "capability.revalidate_failed",
      capability: def.name,
    });
  }
}

/**
 * A replayed answer changed nothing, but the first one may never have arrived:
 * the screens refresh as after the first run.
 */
export function refreshReplay(
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
  result: CapabilityResult<unknown>,
): CapabilityResult<unknown> {
  if (result.replayed && ctx.channel !== "job") {
    const output = result.ok ? result.data : undefined;
    refreshScreens(def, { input, output });
  }
  return result;
}

/** A committed command runs its hooks and refreshes screens. */
export async function afterRun(
  registry: Registry,
  def: Capability,
  ctx: ExecutionContext,
  result: CapabilityResult<unknown>,
  pending: Pending,
): Promise<CapabilityResult<unknown>> {
  if (!result.ok || def.effect === "read") return result;
  const ran = await runHooks(registry, def, ctx, pending.hooks);
  // A keyed failure says the change was saved: a retry replays it as it is.
  const hookError =
    ran && pending.key ? savedNote(def, ctx, ran, pending) : ran;
  if (pending.key && pending.hooks.length) {
    await finishKey(def, ctx, pending.key, hookError);
  }
  // The command committed, so screens refresh even when a hook failed.
  if (ctx.channel !== "job") refreshScreens(def, pending.committed);
  return hookError
    ? fail(hookError, { def, ctx })
    : { ok: true, data: result.data };
}

/** A hook's failure, with what a caller must know before it tries again. */
function savedNote(
  def: Capability,
  ctx: ExecutionContext,
  error: CapabilityErrorDto,
  pending: Pending,
): CapabilityErrorDto {
  const { input, output } = pending.committed ?? {};
  const id = auditRefOf(def, ctx, input, output)?.entityId;
  const record = id ? `${def.entity} ${id}` : `the ${def.entity}`;
  return {
    ...error,
    message: `The change itself was saved (${record}), but a follow-up step failed: ${error.message} Check the record before you repeat it, and use a new key for a new change.`,
  };
}

/** Completes the key in a scope of its own; a failure leaves later retries on `conflict`. */
async function finishKey(
  def: Capability,
  ctx: ExecutionContext,
  key: KeyId,
  failure?: CapabilityErrorDto,
) {
  try {
    await scopeFor(ctx).inOrg((db) => finish(db, key, failure));
  } catch {
    log.error("idempotency key not completed", {
      errorCode: "capability.idempotency_finish_failed",
      capability: def.name,
      orgId: ctx.principal.orgId,
    });
  }
}
