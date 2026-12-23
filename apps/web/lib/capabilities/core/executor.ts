import { sql, TransactionRollbackError } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { revalidatePath } from "next/cache";
import { createLogger } from "@/lib/logging";
import { can } from "@/lib/permissions";
import {
  commandScope,
  currentTenant,
  inOrg,
  markNestedFailure,
  runInTenant,
  TenantScopeAbortedError,
  type ActiveTenant,
} from "@/lib/tenancy";
import type { ZodError } from "zod";
import type { Capability } from "./define";
import type { ExecutionContext, HandlerContext, HookScope } from "./context";
import {
  CapabilityError,
  issuesFromZod,
  toErrorDto,
  type CapabilityErrorDto,
  type CapabilityResult,
} from "./errors";
import type { Registry } from "./registry";

const log = createLogger("capabilities");

/** Largest serialized output a query may return to an agent or MCP client. */
const MAX_OUTPUT_BYTES = 32 * 1024;

type Where = { def: Capability | null; ctx: ExecutionContext };

/**
 * The one way out for every refusal and failure: logs once with
 * `capability.<code>` and returns the result. `reason` replaces the code in
 * the log line when the code alone does not say why; `detail` adds fields.
 */
function fail(
  error: CapabilityErrorDto,
  { def, ctx }: Where,
  extra: { reason?: string; detail?: Record<string, unknown> } = {},
): CapabilityResult<never> {
  log[error.code === "internal" ? "error" : "warn"]("capability failed", {
    errorCode: `capability.${extra.reason ?? error.code}`,
    message: error.message,
    capability: def?.name,
    orgId: ctx.principal.orgId,
    channel: ctx.channel,
    ...extra.detail,
  });
  return { ok: false, error };
}

const forbidden = (where: Where) =>
  fail(
    {
      code: "forbidden",
      message: "You do not have permission to do this.",
    },
    where,
  );

const isOutside = (channel: ExecutionContext["channel"]) =>
  channel === "agent" || channel === "mcp";

export type ExecuteOptions = { dryRun?: boolean };

/** Next actions must be registered and offered on the caller's channel. */
function cleanNextActions(
  registry: Registry,
  dto: CapabilityErrorDto,
  channel: ExecutionContext["channel"],
): CapabilityErrorDto {
  if (!dto.nextActions) return dto;
  const kept = dto.nextActions.filter((n) => {
    const next = registry.get(n);
    return (
      !!next &&
      next.surfaces.includes(channel) &&
      !(next.risk === "R3" && isOutside(channel))
    );
  });
  if (kept.length !== dto.nextActions.length) {
    log.warn("dropped next actions", {
      errorCode: "capability.next_action_dropped",
      dropped: dto.nextActions.length - kept.length,
    });
  }
  const { nextActions: _dropped, ...rest } = dto;
  return kept.length ? { ...rest, nextActions: kept } : rest;
}

function errorResult(
  registry: Registry,
  e: unknown,
  def: Capability,
  ctx: ExecutionContext,
): CapabilityResult<never> {
  const where = { def, ctx };
  if (e instanceof CapabilityError) {
    return fail(cleanNextActions(registry, toErrorDto(e), ctx.channel), where);
  }
  if (e instanceof TenantScopeAbortedError) {
    return fail(
      { code: "internal", message: `${def.name} could not be completed.` },
      where,
      {
        reason: "nested_query_failed",
        detail: { nested: e.capability, sqlState: e.sqlState },
      },
    );
  }
  // Database errors carry SQL and the org id, and the model reads this
  // text: the result is generic, the log has the name, and outside
  // production the message, so a guard violation is findable.
  return fail(
    {
      code: "internal",
      message: `${def.name} could not be completed.`,
    },
    where,
    {
      detail: {
        errorName: e instanceof Error ? e.name : typeof e,
        ...(process.env.NODE_ENV !== "production" && e instanceof Error
          ? { errorMessage: e.message }
          : {}),
      },
    },
  );
}

function invalidOutput(def: Capability) {
  return new CapabilityError(
    "internal",
    `${def.name} produced an invalid result.`,
  );
}

/** What one run carries into the scoped part, and leaves for after the commit. */
type Pending = {
  /** The result of `def.prepare`, the handler's third argument. */
  prepared?: unknown;
  hooks: ((scope: HookScope) => unknown)[];
  planned?: { value: unknown };
  /** Input and output of a committed command, for `def.revalidate`. */
  committed?: { input: unknown; output: unknown };
};

const realDbOf = new WeakMap<Db, Db>();
function noDb(real: Db): Db {
  const refusing = new Proxy({} as Db, {
    get() {
      throw new Error("this capability has db none: use ctx.inOrg");
    },
  });
  realDbOf.set(refusing, real);
  return refusing;
}

function scopeFor(ctx: ExecutionContext): HookScope {
  return {
    inOrg: (fn) =>
      inOrg({ orgId: ctx.principal.orgId, userId: ctx.principal.userId }, fn, {
        base: realDbOf.get(ctx.db) ?? ctx.db,
      }),
  };
}

async function runQuery(
  registry: Registry,
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
  prepared: unknown,
): Promise<CapabilityResult<unknown>> {
  const hctx: HandlerContext = {
    ...ctx,
    dryRun: false,
    afterCommit() {
      throw new Error(`${def.name} is a query and cannot use afterCommit`);
    },
    inOrg: scopeFor(ctx).inOrg,
  };
  const started = Date.now();
  try {
    const checked = def.output.safeParse(
      await def.handler(hctx, input, prepared),
    );
    if (!checked.success) throw invalidOutput(def);
    if (isOutside(ctx.channel)) {
      const bytes = Buffer.byteLength(JSON.stringify(checked.data));
      if (bytes > MAX_OUTPUT_BYTES) {
        return fail(
          {
            code: "output_too_large",
            message: `${def.name} output is ${bytes} bytes, the limit is ${MAX_OUTPUT_BYTES}. Narrow the request.`,
          },
          { def, ctx },
        );
      }
      log.info("capability succeeded", {
        capability: def.name,
        orgId: ctx.principal.orgId,
        channel: ctx.channel,
        durationMs: Date.now() - started,
        bytes,
      });
    }
    return { ok: true, data: checked.data };
  } catch (e) {
    // A nested query fails the command; keep its own SQLSTATE for the log.
    const tenant = currentTenant();
    const state = sqlStateOf(e);
    if (tenant?.within && state) markNestedFailure(tenant, def.name, state);
    return errorResult(registry, e, def, ctx);
  }
}

/**
 * Runs the handler on `ctx.db`, which is already the command's transaction.
 * Throws on failure so the transaction rolls back.
 */
async function runCommand(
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

function invalidInput(def: Capability, ctx: ExecutionContext, e: ZodError) {
  const message = `Invalid input for ${def.name}.`;
  const issues = issuesFromZod(e);
  return fail({ code: "invalid_input", message, issues }, { def, ctx });
}

/** The availability check, the input check and the handler, on `ctx.db`. */
async function runScoped(
  registry: Registry,
  def: Capability,
  rawInput: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
  pending: Pending,
): Promise<CapabilityResult<unknown>> {
  const where = { def, ctx };
  if (def.isAvailable && !(await def.isAvailable(ctx))) {
    return fail(
      {
        code: "unavailable",
        message: `${def.name} is not available right now.`,
      },
      where,
    );
  }
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) return invalidInput(def, ctx, parsed.error);
  if (def.effect === "read") {
    return runQuery(registry, def, parsed.data, ctx, pending.prepared);
  }
  const result = await runCommand(def, parsed.data, ctx, dryRun, pending);
  if (result.ok) {
    pending.committed = { input: parsed.data, output: result.data };
  }
  return result;
}

/**
 * After the commit: each hook runs with no transaction open, and gets an
 * `inOrg` bound to the caller's organisation for its own database work. A hook
 * may fail the result with a CapabilityError; any other failure is logged only.
 */
async function runHooks(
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

let savepointCounter = 0;

/** The SQLSTATE of a database error (wrapped by drizzle or bare), if any. */
function sqlStateOf(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } };
  const code = err?.cause?.code ?? err?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? code
    : undefined;
}

/**
 * Runs a nested query in a read-only savepoint (a write fails with SQLSTATE
 * 25006). The savepoint is always rolled back, then released: a read has no
 * effects to keep, and the command gets read-write back.
 *
 * Contract: a nested query that hit an SQL error fails the whole command, even
 * when the query or its caller swallowed the error. The error is seen either
 * as a throw, or by a `select 1` probe that fails with 25P02 (the savepoint is
 * aborted). The scope is then marked and `inOrg` rolls everything back.
 */
async function inSavepoint(
  tenant: ActiveTenant,
  capability: string,
  run: (db: Db) => Promise<CapabilityResult<unknown>>,
): Promise<CapabilityResult<unknown>> {
  const parent = tenant.db;
  const name = `opentab_sp_${++savepointCounter}`;
  const mark = (sqlState: string) =>
    markNestedFailure(tenant, capability, sqlState);
  await parent.execute(sql.raw(`savepoint ${name}`));
  try {
    await parent.execute(sql`set transaction read only`);
    const result = await run(parent);
    try {
      await parent.execute(sql`select 1`);
    } catch (e) {
      mark(sqlStateOf(e) ?? "25P02");
    }
    return result;
  } catch (e) {
    const state = sqlStateOf(e);
    if (state) mark(state);
    throw e;
  } finally {
    await parent.execute(sql.raw(`rollback to savepoint ${name}`));
    await parent.execute(sql.raw(`release savepoint ${name}`));
  }
}

/**
 * One tenant transaction per top-level call. A query called inside a running
 * scope (a command's handler or a hook) runs on that transaction instead.
 */
function inTenantScope(
  registry: Registry,
  def: Capability,
  rawInput: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
  pending: Pending,
): Promise<CapabilityResult<unknown>> {
  const open = currentTenant();
  if (def.db === "none") {
    // An outside call must never run inside a transaction, also not a caller's.
    if (open) {
      return Promise.resolve(
        fail(
          {
            code: "internal",
            message: `${def.name} could not be completed.`,
          },
          { def, ctx },
          { reason: "outside_call_in_scope" },
        ),
      );
    }
    // The guard scope makes the shared `@/lib/db` throw too, not only ctx.db.
    return commandScope.run({ capability: def.name }, () =>
      runScoped(
        registry,
        def,
        rawInput,
        { ...ctx, db: noDb(ctx.db) },
        dryRun,
        pending,
      ),
    );
  }
  if (open) {
    if (open.orgId !== ctx.principal.orgId) {
      throw new Error("capability called for another organisation");
    }
    if (open.userId !== (ctx.principal.userId ?? null)) {
      return Promise.resolve(
        fail(
          {
            code: "internal",
            message: `${def.name} could not be completed.`,
          },
          { def, ctx },
          { reason: "tenant_user_mismatch" },
        ),
      );
    }
    const nest = () =>
      inSavepoint(open, def.name, (db) =>
        runScoped(registry, def, rawInput, { ...ctx, db }, dryRun, pending),
      );
    // One nested query at a time per level: Promise.all cannot interleave
    // savepoints. A query started inside a nested query gets its own line.
    const turn = open.line.tail.then(() =>
      runInTenant(
        { ...open, line: { tail: Promise.resolve() }, within: def.name },
        nest,
      ),
    );
    open.line.tail = turn.catch(() => undefined);
    return turn;
  }
  return inOrg(
    { orgId: ctx.principal.orgId, userId: ctx.principal.userId },
    (db) => runScoped(registry, def, rawInput, { ...ctx, db }, dryRun, pending),
    { base: ctx.db, readOnly: def.effect === "read" },
  );
}

/**
 * A nested command would escape the outer transaction, dry run and hooks; a
 * capability with `prepare` must not hold a transaction during its outside call.
 */
function refuseNested(
  def: Capability,
  ctx: ExecutionContext,
): CapabilityResult<unknown> | undefined {
  const inside = commandScope.getStore() || currentTenant();
  if (!inside || (def.effect === "read" && !def.prepare)) return undefined;
  const message = `${def.name} cannot run inside another command.`;
  return fail(
    { code: "internal", message },
    { def, ctx },
    { reason: "nested_command" },
  );
}

/**
 * What refuses a call before `prepare` makes an outside call. The checks that
 * need the organisation's rows run again inside the scope; this is the cheap
 * first pass, so a switched-off capability never reaches the outside service.
 */
async function refuseBeforePrepare(
  def: Capability,
  ctx: ExecutionContext,
  dryRun: boolean,
): Promise<CapabilityResult<unknown> | undefined> {
  if (!def.prepare) return undefined;
  const check = def.isAvailable;
  if (
    check &&
    !(await scopeFor(ctx).inOrg(async (db) => check({ ...ctx, db })))
  ) {
    const message = `${def.name} is not available right now.`;
    return fail({ code: "unavailable", message }, { def, ctx });
  }
  if (dryRun && def.dryRun === false) {
    const message = `${def.name} cannot be previewed.`;
    return fail({ code: "dry_run_unsupported", message }, { def, ctx });
  }
  return undefined;
}

/** `def.prepare`, before any transaction; a failure is the call's result. */
async function runPrepare(
  registry: Registry,
  def: Capability,
  rawInput: unknown,
  ctx: ExecutionContext,
): Promise<{ prepared?: unknown } | { failed: CapabilityResult<unknown> }> {
  if (!def.prepare) return {};
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return { failed: invalidInput(def, ctx, parsed.error) };
  }
  try {
    return { prepared: await def.prepare(parsed.data) };
  } catch (e) {
    return { failed: errorResult(registry, e, def, ctx) };
  }
}

/** After the commit: a failing `revalidate` is logged and never fails the call. */
function refreshScreens(def: Capability, pending: Pending) {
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
async function afterRun(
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

/** Builds `execute` over one registry; the app binds it to the real one. */
export function createExecutor(registry: Registry) {
  return async function execute(
    name: string,
    rawInput: unknown,
    ctx: ExecutionContext,
    opts?: ExecuteOptions,
  ): Promise<CapabilityResult<unknown>> {
    const def = registry.get(name);
    if (!def) {
      return fail(
        {
          code: "invalid_input",
          message: `Unknown capability ${name}.`,
        },
        { def: null, ctx },
      );
    }
    const where = { def, ctx };
    if (!def.surfaces.includes(ctx.channel)) {
      return fail(
        {
          code: "unavailable",
          message: `${def.name} is not available here.`,
        },
        where,
      );
    }
    const nested = refuseNested(def, ctx);
    if (nested) return nested;
    // A wrong definition must not expose R3 to an agent or MCP client.
    if (def.risk === "R3" && isOutside(ctx.channel)) return forbidden(where);
    // Permission before parsing, so a refused role learns nothing about input.
    if (!can(ctx.principal.role, def.permission)) return forbidden(where);

    const dryRun = opts?.dryRun === true;
    const pending: Pending = { hooks: [] };
    const early = await refuseBeforePrepare(def, ctx, dryRun).catch((e) =>
      errorResult(registry, e, def, ctx),
    );
    if (early) return early;
    const prep = await runPrepare(registry, def, rawInput, ctx);
    if ("failed" in prep) return prep.failed;
    pending.prepared = prep.prepared;
    let result: CapabilityResult<unknown>;
    try {
      result = await inTenantScope(
        registry,
        def,
        rawInput,
        ctx,
        dryRun,
        pending,
      );
    } catch (e) {
      if (pending.planned && e instanceof TransactionRollbackError) {
        return { ok: true, data: pending.planned.value, dryRun: true };
      }
      return errorResult(registry, e, def, ctx);
    }
    return afterRun(registry, def, ctx, result, pending);
  };
}
