import { z, type ZodError } from "zod";
import { QueryError, toQueryError } from "@opentab/db/query-error";
import { TenantScopeAbortedError } from "@/lib/tenancy";
import { createLogger } from "@/lib/logging";
import type { Capability } from "./define";
import type { ExecutionContext } from "./context";
import {
  CapabilityError,
  toErrorDto,
  issuesFromZod,
  type CapabilityErrorDto,
  type CapabilityIssue,
  type CapabilityResult,
} from "./errors";
import type { Registry } from "./registry";

const log = createLogger("capabilities");

export type Where = { def: Capability | null; ctx: ExecutionContext };

/**
 * The one way out for every refusal and failure, logged once as
 * `capability.<code>`; `reason` replaces the code in the log.
 */
export function fail(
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

export const forbidden = (where: Where) =>
  fail(
    {
      code: "forbidden",
      message: "You do not have permission to do this.",
    },
    where,
  );

export const isOutside = (channel: ExecutionContext["channel"]) =>
  channel === "agent" || channel === "mcp";

/** Next actions must be registered and offered on the caller's channel. */
export function cleanNextActions(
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

export function errorResult(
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
  // The model reads this answer: generic. The log names a failed query; any
  // other message only outside production.
  return fail(
    {
      code: "internal",
      message: `${def.name} could not be completed.`,
    },
    where,
    { detail: errorDetail(e) },
  );
}

/** What the log says about an unexpected error. */
export function errorDetail(thrown: unknown) {
  const e = toQueryError(thrown);
  if (!(e instanceof Error)) return { errorName: typeof e };
  const shown =
    e instanceof QueryError || process.env.NODE_ENV !== "production";
  return { errorName: e.name, ...(shown ? { errorMessage: e.message } : {}) };
}

/** The SQLSTATE of a database error (wrapped by drizzle or bare), if any. */
export function sqlStateOf(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } };
  const code = err?.cause?.code ?? err?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? code
    : undefined;
}

export function invalidOutput(def: Capability) {
  return new CapabilityError(
    "internal",
    `${def.name} produced an invalid result.`,
  );
}

/** An unknown-field issue names this many fields at most. */
const MAX_NAMED_KEYS = 5;

type JsonNode = {
  properties?: Record<string, JsonNode>;
  items?: JsonNode;
};

/** The field names the input accepts at `path`, or null when the schema does not say. */
function fieldsAt(def: Capability, path: PropertyKey[]): string[] | null {
  let node: JsonNode | undefined = z.toJSONSchema(def.input, {
    io: "input",
  }) as JsonNode;
  for (const step of path) {
    node =
      typeof step === "number" ? node?.items : node?.properties?.[String(step)];
  }
  return node?.properties ? Object.keys(node.properties) : null;
}

/** The issues, with an unknown field named and the allowed fields listed. */
function unknownFieldIssues(def: Capability, e: ZodError): CapabilityIssue[] {
  return issuesFromZod(e).map((item, i) => {
    const issue = e.issues[i];
    if (issue.code !== "unrecognized_keys") return item;
    const allowed = fieldsAt(def, issue.path);
    const shown = issue.keys.slice(0, MAX_NAMED_KEYS).join(", ");
    const more = issue.keys.length - MAX_NAMED_KEYS;
    const names = more > 0 ? `${shown} and ${more} more` : shown;
    const message = allowed
      ? `Unknown field ${names}. Allowed fields: ${allowed.join(", ")}.`
      : `Unknown field ${names}.`;
    return { path: item.path, message };
  });
}

export function invalidInput(
  def: Capability,
  ctx: ExecutionContext,
  e: ZodError,
) {
  const message = `Invalid input for ${def.name}.`;
  const issues = unknownFieldIssues(def, e);
  return fail({ code: "invalid_input", message, issues }, { def, ctx });
}

/** What a switched-off capability throws; thrown so a transaction rolls back. */
export function notAvailable(def: Capability) {
  return new CapabilityError(
    "unavailable",
    `${def.name} is not available right now.`,
  );
}
