import { sql, TransactionRollbackError } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { can, demoRefusal } from "@/lib/permissions";
import {
  commandScope,
  currentTenant,
  inOrg,
  markNestedFailure,
  runInTenant,
  type ActiveTenant,
} from "@/lib/tenancy";
import type { Capability } from "./define";
import { userOf, type ExecutionContext, type HandlerContext } from "./context";
import type { CapabilityResult } from "./errors";
import type { Registry } from "./registry";
import { baseOf, noDb, scopeFor } from "./scope";
import {
  errorResult,
  fail,
  forbidden,
  invalidInput,
  invalidOutput,
  isOutside,
  notAvailable,
  sqlStateOf,
} from "./failure";
import {
  afterRun,
  refreshReplay,
  runCommand,
  runPrepare,
  type Pending,
} from "./command";
import { recordOk, recordRefusal } from "./audit";
import { actorMatchesChannel, approvalRule, claimProposal } from "./approval";
import type { Diff } from "./diff";
import { hashInput } from "./input-hash";
import {
  claim,
  isValidKey,
  replayOf,
  storeAnswer,
  type KeyId,
} from "./idempotency";

const log = createLogger("capabilities");

/** Largest serialized output a query may return to an agent or MCP client. */
const MAX_OUTPUT_BYTES = 32 * 1024;

export type ExecuteOptions = {
  dryRun?: boolean;
  /** Gets the diff of the run; `changed` when an approved run found another one. */
  onDiff?: (diff: Diff, changed: boolean) => void;
  /** Called once when this call's own transaction committed, before its hooks run. */
  onCommit?: () => void;
};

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

/** The availability check and the handler, on `ctx.db`; the input is parsed. */
async function runScoped(
  registry: Registry,
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
  pending: Pending,
): Promise<CapabilityResult<unknown>> {
  if (pending.key) {
    // First statement of the transaction: two calls with one key meet here.
    const stored = await claim(ctx.db, pending.key);
    if (stored) {
      pending.replayed = true;
      return replayOf(stored);
    }
  }
  // Same transaction as the write: a failure below rolls the claim back.
  if (pending.approved) {
    pending.approvedDiff = (await claimProposal(ctx.db, def, ctx, input))
      .diff as Diff;
  }
  if (def.isAvailable && !(await def.isAvailable(ctx))) {
    // Thrown, not returned: the command's transaction must roll back.
    throw notAvailable(def);
  }
  if (def.effect === "read") {
    return runQuery(registry, def, input, ctx, pending.prepared);
  }
  const result = await runCommand(def, input, ctx, dryRun, pending);
  if (result.ok) {
    if (pending.key) {
      const done = pending.hooks.length === 0;
      await storeAnswer(ctx.db, pending.key, result.data, done);
    }
    await recordOk(ctx.db, def, ctx, input, result.data);
    pending.committed = { input, output: result.data };
  }
  return result;
}

let savepointCounter = 0;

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
    // A thrown error skips the probe above: a swallowed SQL error before it
    // must still fail the command.
    let state = sqlStateOf(e);
    if (!state) {
      try {
        await parent.execute(sql`select 1`);
      } catch (probe) {
        state = sqlStateOf(probe) ?? "25P02";
      }
    }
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
  input: unknown,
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
        input,
        { ...ctx, db: noDb(ctx.db) },
        dryRun,
        pending,
      ),
    );
  }
  if (open) {
    const mismatch =
      open.orgId !== ctx.principal.orgId
        ? "tenant_org_mismatch"
        : open.userId !== (ctx.principal.userId ?? null)
          ? "tenant_user_mismatch"
          : null;
    if (mismatch) {
      return Promise.resolve(
        fail(
          {
            code: "internal",
            message: `${def.name} could not be completed.`,
          },
          { def, ctx },
          { reason: mismatch },
        ),
      );
    }
    const nest = () =>
      inSavepoint(open, def.name, (db) =>
        runScoped(registry, def, input, { ...ctx, db }, dryRun, pending),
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
    (db) => runScoped(registry, def, input, { ...ctx, db }, dryRun, pending),
    { base: baseOf(ctx.db), readOnly: def.effect === "read" },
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

/** The row a keyed call claims. The hash is always computed, secrets included. */
function keyOf(
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
  key: string,
): KeyId {
  return {
    orgId: ctx.principal.orgId,
    userId: userOf(ctx),
    key,
    capability: def.name,
    inputHash: hashInput(input),
  };
}

/**
 * A command's write rules: an agent or MCP write needs an approval; then the
 * key rule. A refusal, or the row to claim (none for the web).
 */
function keyRule(
  registry: Registry,
  def: Capability,
  ctx: ExecutionContext,
  input: unknown,
): { refused: CapabilityResult<unknown> } | { key?: KeyId; approved?: true } {
  const refusedApproval = isOutside(ctx.channel) && approvalRule(def, ctx);
  if (refusedApproval) return { refused: refusedApproval };
  const approved = isOutside(ctx.channel) ? (true as const) : undefined;
  const key = ctx.idempotencyKey;
  if (key && def.secretOutput) {
    const error = {
      code: "invalid_input",
      message: `${def.name} does not take an idempotency key.`,
    } as const; // a stored answer would keep the secret
    return { refused: fail(error, { def, ctx }) };
  }
  if (key ? !isValidKey(key) : isOutside(ctx.channel)) {
    const message = key
      ? "The idempotency key is not valid."
      : `${def.name} needs an idempotency key.`;
    return { refused: fail({ code: "invalid_input", message }, { def, ctx }) };
  }
  if (!key) return { approved };
  try {
    return { key: keyOf(def, ctx, input, key), approved };
  } catch (e) {
    return { refused: errorResult(registry, e, def, ctx) };
  }
}

function emitDiff(
  opts: ExecuteOptions | undefined,
  pending: Pending,
  changed: boolean,
) {
  if (pending.diff) opts?.onDiff?.(pending.diff, changed);
}

/** Tells the caller that this call's own transaction committed. */
function announceCommit(
  opts: ExecuteOptions | undefined,
  result: CapabilityResult<unknown>,
) {
  if (result.ok) opts?.onCommit?.();
}

/** What the audit wrapper learns from a run: the parsed input, once it exists. */
type Seen = { input?: unknown; output?: unknown };

/** The checks that run before the input is read: actor, surface, risk, role, demo. */
function refusedBeforeParsing(
  def: Capability,
  ctx: ExecutionContext,
): CapabilityResult<unknown> | null {
  const where = { def, ctx };
  // The channel must fit who calls: an approval counts only for its own actor.
  if (!actorMatchesChannel(ctx)) return forbidden(where);
  if (!def.surfaces.includes(ctx.channel)) {
    return fail(
      {
        code: "unavailable",
        message: `${def.name} is not available here.`,
      },
      where,
    );
  }
  // A wrong definition must not expose R3 to an agent or MCP client.
  if (def.risk === "R3" && isOutside(ctx.channel)) return forbidden(where);
  // Permission before parsing, so a refused role learns nothing about input.
  if (!can(ctx.principal.role, def.permission)) return forbidden(where);
  const demo = demoRefusal(ctx.principal, def.name);
  return demo ? fail(demo, where) : null;
}

/** Builds `execute` over one registry; the app binds it to the real one. */
export function createExecutor(registry: Registry) {
  async function attempt(
    def: Capability,
    rawInput: unknown,
    ctx: ExecutionContext,
    opts: ExecuteOptions | undefined,
    seen: Seen,
  ): Promise<CapabilityResult<unknown>> {
    const refused = refusedBeforeParsing(def, ctx);
    if (refused) return refused;
    const where = { def, ctx };

    let parsed: ReturnType<typeof def.input.safeParse>;
    try {
      parsed = def.input.safeParse(rawInput ?? {});
    } catch (e) {
      return errorResult(registry, e, def, ctx);
    }
    if (!parsed.success) return invalidInput(def, ctx, parsed.error);
    const input = parsed.data;
    seen.input = input;

    const dryRun = opts?.dryRun === true;
    if (dryRun && def.dryRun === false) {
      const message = `${def.name} cannot be previewed.`;
      return fail({ code: "dry_run_unsupported", message }, where);
    }
    const pending: Pending = { hooks: [] };
    if (def.effect === "write" && !dryRun) {
      const keyed = keyRule(registry, def, ctx, input);
      if ("refused" in keyed) return keyed.refused;
      pending.key = keyed.key;
      pending.approved = keyed.approved;
    }
    const prep = await runPrepare(
      registry,
      def,
      input,
      ctx,
      pending.key,
      pending.approved,
    );
    if ("ended" in prep) return refreshReplay(def, ctx, input, prep.ended);
    pending.prepared = prep.prepared;
    let result: CapabilityResult<unknown>;
    try {
      result = await inTenantScope(registry, def, input, ctx, dryRun, pending);
    } catch (e) {
      emitDiff(opts, pending, pending.changed === true);
      if (pending.planned && e instanceof TransactionRollbackError) {
        return { ok: true, data: pending.planned.value, dryRun: true };
      }
      return errorResult(registry, e, def, ctx);
    }
    emitDiff(opts, pending, false);
    if (pending.replayed) return refreshReplay(def, ctx, input, result);
    announceCommit(opts, result);
    const after = await afterRun(registry, def, ctx, result, pending);
    seen.output = pending.committed?.output;
    return after;
  }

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
    const nested = refuseNested(def, ctx);
    if (nested) return nested;
    const seen: Seen = {};
    const result = await attempt(def, rawInput, ctx, opts, seen);
    // The one place a refusal is recorded. A query and a dry run write
    // nothing; a committed command wrote its own ok row in its transaction.
    if (
      !result.ok &&
      !result.replayed &&
      def.effect === "write" &&
      opts?.dryRun !== true
    ) {
      await recordRefusal(def, ctx, result.error.code, seen);
    }
    return result;
  };
}
