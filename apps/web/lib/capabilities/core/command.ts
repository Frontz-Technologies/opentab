import { TransactionRollbackError } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { createLogger } from "@/lib/logging";
import { commandScope } from "@/lib/tenancy";
import type { Capability } from "./define";
import type { ExecutionContext, HandlerContext, HookScope } from "./context";
import {
  CapabilityError,
  toErrorDto,
  type CapabilityErrorDto,
  type CapabilityResult,
} from "./errors";
import type { Registry } from "./registry";
import { scopeFor } from "./scope";
import {
  errorResult,
  cleanNextActions,
  fail,
  invalidInput,
  invalidOutput,
} from "./failure";

const log = createLogger("capabilities");

/** What one run carries into the scoped part, and leaves for after the commit. */
export type Pending = {
  /** The result of `def.prepare`, the handler's third argument. */
  prepared?: unknown;
  hooks: ((scope: HookScope) => unknown)[];
  planned?: { value: unknown };
  /** Input and output of a committed command, for `def.revalidate`. */
  committed?: { input: unknown; output: unknown };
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
  if (dryRun && def.dryRun === false) {
    return fail(
      {
        code: "dry_run_unsupported",
        message: `${def.name} cannot be previewed.`,
      },
      { def, ctx },
    );
  }
  const hctx: HandlerContext = {
    ...ctx,
    dryRun,
    afterCommit: (fn) => void pending.hooks.push(fn),
    inOrg: scopeFor(ctx).inOrg,
  };
  // The scope covers the handler, not the checks around it.
  const checked = def.output.safeParse(
    await commandScope.run({ capability: def.name }, () =>
      def.handler(hctx, input, pending.prepared),
    ),
  );
  if (!checked.success) throw invalidOutput(def);
  if (dryRun) {
    pending.planned = { value: checked.data };
    throw new TransactionRollbackError();
  }
  return { ok: true, data: checked.data };
}

/**
 * After the commit: each hook runs with no transaction open, and gets an
 * `inOrg` bound to the caller's organisation for its own database work. A hook
 * may fail the result with a CapabilityError; any other failure is logged only.
 */
export async function runHooks(
  registry: Registry,
  def: Capability,
  ctx: ExecutionContext,
  hooks: Pending["hooks"],
): Promise<CapabilityErrorDto | undefined> {
  const scope = scopeFor(ctx);
  for (const hook of hooks) {
    try {
      await hook(scope);
    } catch (e) {
      if (e instanceof CapabilityError) {
        return cleanNextActions(registry, toErrorDto(e), ctx.channel);
      }
      log.error("after-commit hook failed", {
        errorCode: "capability.after_commit_failed",
        capability: def.name,
        orgId: ctx.principal.orgId,
      });
    }
  }
  return undefined;
}

/**
 * `def.prepare`, before any transaction; a failure is the call's result. A
 * switched-off capability or a refused preview never reaches the outside call;
 * the availability check runs again inside the scope, which is the real one.
 */
export async function runPrepare(
  registry: Registry,
  def: Capability,
  rawInput: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
): Promise<{ prepared?: unknown } | { failed: CapabilityResult<unknown> }> {
  if (!def.prepare) return {};
  const where = { def, ctx };
  const check = def.isAvailable;
  try {
    if (
      check &&
      !(await scopeFor(ctx).inOrg(async (db) => check({ ...ctx, db })))
    ) {
      const message = `${def.name} is not available right now.`;
      return { failed: fail({ code: "unavailable", message }, where) };
    }
    if (dryRun && def.dryRun === false) {
      const message = `${def.name} cannot be previewed.`;
      return { failed: fail({ code: "dry_run_unsupported", message }, where) };
    }
    const parsed = def.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      return { failed: invalidInput(def, ctx, parsed.error) };
    }
    return { prepared: await def.prepare(parsed.data, ctx.principal.orgId) };
  } catch (e) {
    return { failed: errorResult(registry, e, def, ctx) };
  }
}

/** After the commit: a failing `revalidate` is logged and never fails the call. */
export function refreshScreens(def: Capability, pending: Pending) {
  try {
    const { input, output } = pending.committed ?? {};
    for (const path of def.revalidate?.(input, output) ?? []) {
      revalidatePath(path);
    }
  } catch {
    log.warn("revalidate failed", {
      errorCode: "capability.revalidate_failed",
      capability: def.name,
    });
  }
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
  const hookError = await runHooks(registry, def, ctx, pending.hooks);
  // The command committed, so screens refresh even when a hook failed.
  if (ctx.channel !== "job") refreshScreens(def, pending);
  return hookError
    ? fail(hookError, { def, ctx })
    : { ok: true, data: result.data };
}
