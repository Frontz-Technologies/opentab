import { TransactionRollbackError } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { Db } from "@opentab/db";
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

const fail = (error: CapabilityErrorDto): CapabilityResult<never> => ({
  ok: false,
  error,
});

const forbidden = () =>
  fail({
    code: "forbidden",
    message: "You do not have permission to do this.",
  });

const isOutside = (channel: ExecutionContext["channel"]) =>
  channel === "agent" || channel === "mcp";

export type ExecuteOptions = { dryRun?: boolean };

/** Builds `execute` over one registry; the app binds it to the real one. */
export function createExecutor(registry: Registry) {
  /** Next actions must be registered and offered on the caller's channel. */
  function cleanNextActions(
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
    e: unknown,
    def: Capability,
    ctx: ExecutionContext,
  ): CapabilityResult<never> {
    if (e instanceof CapabilityError) {
      return fail(cleanNextActions(toErrorDto(e), ctx.channel));
    }
    if (e instanceof ForbiddenError) return forbidden();
    // Database errors carry SQL and the org id, and the model reads this
    // text: log the detail, return a generic message.
    log.error("capability failed", {
      errorCode: "capability.internal",
      capability: def.name,
      orgId: ctx.principal.orgId,
      errorName: e instanceof Error ? e.name : typeof e,
    });
    return fail({
      code: "internal",
      message: `${def.name} could not be completed.`,
    });
  }

  function invalidOutput(def: Capability, ctx: ExecutionContext) {
    log.error("capability output failed its schema", {
      errorCode: "capability.invalid_output",
      capability: def.name,
      orgId: ctx.principal.orgId,
    });
    return new CapabilityError(
      "internal",
      `${def.name} produced an invalid result.`,
    );
  }

  async function runQuery(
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
      if (!checked.success) throw invalidOutput(def, ctx);
      if (isOutside(ctx.channel)) {
        const bytes = Buffer.byteLength(JSON.stringify(checked.data));
        if (bytes > MAX_OUTPUT_BYTES) {
          return fail({
            code: "output_too_large",
            message: `${def.name} output is ${bytes} bytes, the limit is ${MAX_OUTPUT_BYTES}. Narrow the request.`,
          });
        }
      }
      return { ok: true, data: checked.data };
    } catch (e) {
      return errorResult(e, def, ctx);
    }
  }

  async function runCommand(
    def: Capability,
    input: unknown,
    ctx: ExecutionContext,
    dryRun: boolean,
  ): Promise<CapabilityResult<unknown>> {
    if (dryRun && def.dryRun === false) {
      return fail({
        code: "dry_run_unsupported",
        message: `${def.name} cannot be previewed.`,
      });
    }
    const hooks: (() => unknown)[] = [];
    let planned = undefined as { value: unknown } | undefined;
    // Read outside the scope: the shared-db guard throws inside it.
    const begin = ctx.db.transaction.bind(ctx.db) as Db["transaction"];
    let output: unknown;
    try {
      output = await commandScope.run({ capability: def.name }, () =>
        begin(async (tx) => {
          const hctx: HandlerContext = {
            ...ctx,
            db: tx,
            dryRun,
            afterCommit: (fn) => void hooks.push(fn),
          };
          const checked = def.output.safeParse(await def.handler(hctx, input));
          if (!checked.success) throw invalidOutput(def, ctx);
          if (dryRun) {
            planned = { value: checked.data };
            tx.rollback();
          }
          return checked.data;
        }),
      );
    } catch (e) {
      if (planned && e instanceof TransactionRollbackError) {
        return { ok: true, data: planned.value, dryRun: true };
      }
      return errorResult(e, def, ctx);
    }

    let hookError: CapabilityErrorDto | undefined;
    for (const hook of hooks) {
      try {
        await hook();
      } catch (e) {
        if (e instanceof CapabilityError) {
          hookError = cleanNextActions(toErrorDto(e), ctx.channel);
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
    return hookError ? fail(hookError) : { ok: true, data: output };
  }

  return async function execute(
    name: string,
    rawInput: unknown,
    ctx: ExecutionContext,
    opts?: ExecuteOptions,
  ): Promise<CapabilityResult<unknown>> {
    const def = registry.get(name);
    if (!def) {
      return fail({
        code: "invalid_input",
        message: `Unknown capability ${name}.`,
      });
    }
    if (!def.surfaces.includes(ctx.channel)) {
      return fail({
        code: "unavailable",
        message: `${def.name} is not available here.`,
      });
    }
    // A wrong definition must not expose R3 to an agent or MCP client.
    if (def.risk === "R3" && isOutside(ctx.channel)) {
      log.warn("R3 capability refused on this channel", {
        errorCode: "capability.forbidden",
        capability: def.name,
        channel: ctx.channel,
      });
      return forbidden();
    }
    // Permission before parsing, so a refused role learns nothing about input.
    if (!can(ctx.principal.role, def.permission)) return forbidden();
    try {
      if (def.isAvailable && !(await def.isAvailable(ctx))) {
        return fail({
          code: "unavailable",
          message: `${def.name} is not available right now.`,
        });
      }
      const parsed = def.input.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return fail({
          code: "invalid_input",
          message: `Invalid input for ${def.name}.`,
          issues: issuesFromZod(parsed.error),
        });
      }
      return def.effect === "read"
        ? await runQuery(def, parsed.data, ctx)
        : await runCommand(def, parsed.data, ctx, opts?.dryRun === true);
    } catch (e) {
      return errorResult(e, def, ctx);
    }
  };
}
