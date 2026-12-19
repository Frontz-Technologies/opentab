import { TransactionRollbackError } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { commandScope } from "@/lib/db-scope";
import { createLogger } from "@/lib/logging";
import { can, ForbiddenError } from "@/lib/permissions";
import type { Capability } from "./define";
import type { ExecutionContext, HandlerContext } from "./context";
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
  if (e instanceof ForbiddenError) return forbidden(where);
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

async function runQuery(
  registry: Registry,
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
): Promise<CapabilityResult<unknown>> {
  const hctx: HandlerContext = {
    ...ctx,
    dryRun: false,
    afterCommit() {
      throw new Error(`${def.name} is a query and cannot use afterCommit`);
    },
  };
  try {
    const checked = def.output.safeParse(await def.handler(hctx, input));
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
    }
    return { ok: true, data: checked.data };
  } catch (e) {
    return errorResult(registry, e, def, ctx);
  }
}

async function runCommand(
  registry: Registry,
  def: Capability,
  input: unknown,
  ctx: ExecutionContext,
  dryRun: boolean,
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
  const hooks: (() => unknown)[] = [];
  let planned = undefined as { value: unknown } | undefined;
  let output: unknown;
  try {
    // The scope covers the handler, not the call that opens the transaction.
    output = await ctx.db.transaction(async (tx) => {
      const hctx: HandlerContext = {
        ...ctx,
        db: tx,
        dryRun,
        afterCommit: (fn) => void hooks.push(fn),
      };
      const checked = def.output.safeParse(
        await commandScope.run({ capability: def.name }, () =>
          def.handler(hctx, input),
        ),
      );
      if (!checked.success) throw invalidOutput(def);
      if (dryRun) {
        planned = { value: checked.data };
        tx.rollback();
      }
      return checked.data;
    });
  } catch (e) {
    if (planned && e instanceof TransactionRollbackError) {
      return { ok: true, data: planned.value, dryRun: true };
    }
    return errorResult(registry, e, def, ctx);
  }

  let hookError: CapabilityErrorDto | undefined;
  for (const hook of hooks) {
    try {
      await hook();
    } catch (e) {
      if (e instanceof CapabilityError) {
        hookError = cleanNextActions(registry, toErrorDto(e), ctx.channel);
        break;
      }
      log.error("after-commit hook failed", {
        errorCode: "capability.after_commit_failed",
        capability: def.name,
        orgId: ctx.principal.orgId,
      });
    }
  }
  // The command committed, so screens refresh even when a hook failed.
  if (ctx.channel !== "job") {
    try {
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
  return hookError ? fail(hookError, { def, ctx }) : { ok: true, data: output };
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
    // Commands compose through lib functions inside one handler: a nested
    // command would escape the outer transaction, dry run and hooks.
    if (def.effect !== "read" && commandScope.getStore()) {
      return fail(
        {
          code: "internal",
          message: `${def.name} cannot run inside another command.`,
        },
        where,
        { reason: "nested_command" },
      );
    }
    // A wrong definition must not expose R3 to an agent or MCP client.
    if (def.risk === "R3" && isOutside(ctx.channel)) return forbidden(where);
    // Permission before parsing, so a refused role learns nothing about input.
    if (!can(ctx.principal.role, def.permission)) return forbidden(where);
    try {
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
      if (!parsed.success) {
        return fail(
          {
            code: "invalid_input",
            message: `Invalid input for ${def.name}.`,
            issues: issuesFromZod(parsed.error),
          },
          where,
        );
      }
      return def.effect === "read"
        ? await runQuery(registry, def, parsed.data, ctx)
        : await runCommand(
            registry,
            def,
            parsed.data,
            ctx,
            opts?.dryRun === true,
          );
    } catch (e) {
      return errorResult(registry, e, def, ctx);
    }
  };
}
