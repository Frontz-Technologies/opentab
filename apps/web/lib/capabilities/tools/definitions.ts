import { tool, zodSchema } from "ai";
import { createLogger } from "@/lib/logging";
import { z } from "zod";
import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { createExecutor } from "../core/executor";
import type { Registry } from "../core/registry";
import { registry } from "../registry";
import {
  callOf,
  catalogueLine,
  describeEntity,
  inputSchema,
  offeredCapabilities,
  toolOf,
  type ToolName,
} from "./catalogue";
import { failureFor, toolError, type ToolError } from "./errors";
import { echo, refusal, resolve } from "./resolve";

type Args = {
  entity: string;
  id?: string;
  action?: string;
  input?: Record<string, unknown>;
};

const NOT_YET =
  "Changes through the assistant are not available yet. Tell the user to make this change in the app.";

const HELP: Record<ToolName, string> = {
  describe:
    "Shows the calls for one entity with their input schemas. For an entity with many actions, name one in action to see its schema.",
  search:
    "Finds records of an entity. Call describe first to see the filters. input: the filters. When several records match equally, do not pick one for the user: ask for more to go on.",
  get: "Reads one record, or the entity's only record. id: the record id.",
  report:
    "Runs a report: a read-only question about the books. Call describe first to see its fields. action: its name. input: its fields.",
  create: "Creates a record. input: its fields.",
  update:
    "Changes a record. id: the record id. input: only the fields to change.",
  delete: "Deletes a record. id: the record id.",
  act: "Runs a named action that changes data. action: its name. id: only for an action on one record.",
};

/** The call with its id and input as one capability input; the id wins. */
export function payloadOf({ id, input }: Args) {
  return { ...input, ...(id === undefined ? {} : { id }) };
}

const log = createLogger("capabilities");

/** What a tool answers: data, or the error the model can correct itself from. */
type Outcome = { data: unknown } | ToolError;

/** A tool without its wrapper: the AI SDK and MCP adapters both build from it. */
export type ToolDefinition = {
  name: ToolName;
  description: string;
  input: z.ZodObject;
  /** The capabilities behind the tool, for its hints. */
  caps: Capability[];
  run: (args: Args) => Promise<Outcome>;
};

/** Keys in `raw` that `kept` (the parse of it) does not have: something the schema does not name. */
function hasExtra(raw: unknown, kept: unknown): boolean {
  if (Array.isArray(raw)) {
    return !Array.isArray(kept) || raw.some((v, i) => hasExtra(v, kept[i]));
  }
  if (raw && typeof raw === "object") {
    if (!kept || typeof kept !== "object") return true;
    const k = kept as Record<string, unknown>;
    return Object.entries(raw).some(
      ([key, v]) => !(key in k) || hasExtra(v, k[key]),
    );
  }
  return false;
}

/**
 * On MCP an answer holds what `mcp.output` names (else `output`) and nothing
 * more: a field the schema does not name is a fault, and the value is never sent.
 */
function declared(cap: Capability, data: unknown): Outcome {
  const parsed = (cap.mcp?.output ?? cap.output).safeParse(data);
  if (parsed.success && !hasExtra(data, parsed.data)) {
    return { data: parsed.data };
  }
  log.warn("mcp answer does not match its declared output", {
    capability: cap.name,
  });
  return toolError("internal", "The answer could not be shown.");
}

/**
 * The tools for one user, as neutral definitions. A tool with nothing to
 * offer is left out. Context is closed over: the caller never sends an
 * organisation, user or role. Reads run through the executor; a write answers
 * "not available yet" until the approval gate exists. `from` is for tests.
 */
export function genericDefinitions(
  ctx: ExecutionContext,
  from: Registry = registry,
): ToolDefinition[] {
  const execute = createExecutor(from);
  const caps = offeredCapabilities(ctx, from);
  const out: ToolDefinition[] = [];

  async function run(
    tool: Exclude<ToolName, "describe">,
    args: Args,
  ): Promise<Outcome> {
    const found = resolve(ctx, tool, args.entity, args.action, from);
    if ("error" in found) return found;
    const { cap } = found;
    if (args.id !== undefined && !inputSchema(cap).properties?.id) {
      return toolError("invalid_input", `${callOf(cap)} takes no id.`);
    }
    if (cap.effect === "write") return toolError("unavailable", NOT_YET);
    const result = await execute(cap.name, payloadOf(args), ctx);
    if (!result.ok) return failureFor(ctx, cap, result.error, from);
    return ctx.channel === "mcp"
      ? declared(cap, result.data)
      : { data: result.data };
  }

  const add = (
    name: ToolName,
    own: Capability[],
    shape: Record<string, z.ZodType>,
    call: (args: Args) => Promise<Outcome>,
  ) => {
    if (!own.length) return;
    const entities = [...new Set(own.map((c) => c.entity))];
    const lines =
      name === "describe"
        ? `Entities: ${entities.join(", ")}`
        : own.map(catalogueLine).join("\n");
    out.push({
      name,
      description: `${HELP[name]}\n${lines}`,
      caps: name === "describe" ? [] : own,
      input: z.strictObject(
        {
          entity: z.enum(entities as [string, ...string[]], {
            error: (issue) => refusal(ctx, name, issue.input, undefined, from),
          }),
          ...shape,
        },
        {
          error: (issue) =>
            issue.code === "unrecognized_keys"
              ? `Unknown argument ${issue.keys.map((k) => `"${echo(k)}"`).join(", ")}. Put fields of the call in "input".`
              : undefined,
        },
      ),
      run: call,
    });
  };
  const id = z.string().optional();
  const input = z.record(z.string(), z.unknown()).optional();
  const named = (tool: ToolName) => caps.filter((c) => toolOf(c) === tool);
  const withAction = (tool: "act" | "report") => {
    const own = named(tool);
    if (!own.length) return;
    const action = z.enum(own.map((c) => c.action!) as [string, ...string[]], {
      error: (issue) =>
        `Unknown action "${echo(issue.input)}". Actions: ${own.map(callOf).join("; ")}.`,
    });
    add(tool, own, { id, action, input }, (a) => run(tool, a));
  };

  add("describe", caps, { action: z.string().optional() }, async (a) => {
    const calls = describeEntity(ctx, a.entity, a.action, from);
    return calls.length
      ? { data: calls }
      : toolError(
          "invalid_input",
          refusal(ctx, "describe", a.entity, a.action, from),
        );
  });
  add("search", named("search"), { input }, (a) => run("search", a));
  add("get", named("get"), { id, input }, (a) => run("get", a));
  withAction("report");
  add("create", named("create"), { input }, (a) => run("create", a));
  add("update", named("update"), { id, input }, (a) => run("update", a));
  add("delete", named("delete"), { id: z.string() }, (a) => run("delete", a));
  withAction("act");
  return out;
}

/**
 * The tools in the AI SDK shape, keyed by name. `strict` is off: a free
 * `input` object does not fit strict schemas.
 */
export function createGenericTools(
  ctx: ExecutionContext,
  from: Registry = registry,
): Record<string, unknown> {
  return Object.fromEntries(
    genericDefinitions(ctx, from).map((def) => [
      def.name,
      (tool as Function)({
        description: def.description,
        inputSchema: zodSchema(def.input),
        strict: false,
        execute: async (args: Args) => {
          const out = await def.run(args);
          return "error" in out ? out : out.data;
        },
      }),
    ]),
  );
}
