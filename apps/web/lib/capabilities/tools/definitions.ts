import { tool, zodSchema } from "ai";
import { z } from "zod";
import type { Operation } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { execute } from "../core/execute";
import type { CapabilityName } from "../registry";
import {
  callOf,
  catalogueLine,
  describeEntity,
  inputSchema,
  offeredCapabilities,
} from "./catalogue";
import { failureFor, toolError } from "./errors";
import type { ToolOptions } from "./offered";
import { echo, refusal, resolve } from "./resolve";

type Args = {
  entity: string;
  id?: string;
  action?: string;
  input?: Record<string, unknown>;
};

const NOT_YET =
  "Changes through the assistant are not available yet. Tell the user to make this change in the app.";

const HELP: Record<Operation | "describe", string> = {
  describe:
    "Shows the calls for one entity with their input schemas. For an entity with many actions, name one in action to see its schema.",
  search: "Finds records of an entity. input: the filters.",
  get: "Reads one record, or the entity's only record. id: the record id.",
  create: "Creates a record. input: its fields.",
  update:
    "Changes a record. id: the record id. input: only the fields to change.",
  delete: "Deletes a record. id: the record id.",
  act: "Runs a named action. action: its name. id: only for an action on one record.",
};

/** The call with its id and input as one capability input; the id wins. */
export function payloadOf({ id, input }: Args) {
  return { ...input, ...(id === undefined ? {} : { id }) };
}

async function run(
  ctx: ExecutionContext,
  operation: Operation,
  args: Args,
  opts: ToolOptions,
) {
  const found = resolve(ctx, operation, args.entity, args.action, opts);
  if ("error" in found) return found;
  const { cap } = found;
  if (args.id !== undefined && !inputSchema(cap).properties?.id) {
    return toolError("invalid_input", `${callOf(cap)} takes no id.`);
  }
  if (cap.effect === "write") return toolError("unavailable", NOT_YET);
  const result = await execute(
    cap.name as CapabilityName,
    payloadOf(args),
    ctx,
  );
  return result.ok ? result.data : failureFor(ctx, cap, result.error, opts);
}

/**
 * The seven tools for one user, keyed by name. A tool with nothing to offer is
 * left out. Context is closed over: the model never sends an organisation,
 * user or role. Reads run through `execute`; a write answers "not available
 * yet" until the approval gate exists; `writes: false` leaves the write calls
 * out altogether. `strict` is off: a free `input` object does not fit strict
 * schemas. Any other argument is refused by name.
 */
export function createGenericTools(
  ctx: ExecutionContext,
  opts: ToolOptions = {},
): Record<string, unknown> {
  const caps = offeredCapabilities(ctx, opts);
  const tools: Record<string, unknown> = {};
  const add = (
    name: Operation | "describe",
    ops: Operation[],
    shape: Record<string, z.ZodType>,
    call: (args: Args) => unknown,
  ) => {
    const own = caps.filter((c) => ops.includes(c.operation));
    if (!own.length) return;
    const entities = [...new Set(own.map((c) => c.entity))];
    const op = name;
    const lines =
      name === "describe"
        ? `Entities: ${entities.join(", ")}`
        : own.map(catalogueLine).join("\n");
    tools[name] = (tool as Function)({
      description: `${HELP[name]}\n${lines}`,
      inputSchema: zodSchema(
        z.strictObject({
          entity: z.enum(entities as [string, ...string[]], {
            error: (issue) => refusal(ctx, op, issue.input, undefined, opts),
          }),
          ...shape,
        }),
      ),
      strict: false,
      execute: async (args: Args) => call(args),
    });
  };
  const id = z.string().optional();
  const input = z.record(z.string(), z.unknown()).optional();

  add(
    "describe",
    ["search", "get", "create", "update", "delete", "act"],
    { action: z.string().optional() },
    (a) => {
      const calls = describeEntity(ctx, a.entity, a.action, opts);
      return calls.length
        ? calls
        : toolError(
            "invalid_input",
            refusal(ctx, "describe", a.entity, a.action, opts),
          );
    },
  );
  add("search", ["search"], { input }, (a) => run(ctx, "search", a, opts));
  add("get", ["get"], { id, input }, (a) => run(ctx, "get", a, opts));
  add("create", ["create"], { input }, (a) => run(ctx, "create", a, opts));
  add("update", ["update"], { id, input }, (a) => run(ctx, "update", a, opts));
  add("delete", ["delete"], { id: z.string() }, (a) =>
    run(ctx, "delete", a, opts),
  );
  const actions = caps.filter((c) => c.operation === "act");
  if (actions.length) {
    const action = z.enum(
      actions.map((c) => c.action!) as [string, ...string[]],
      {
        error: (issue) =>
          `Unknown action "${echo(issue.input)}". Actions: ${actions.map(callOf).join("; ")}.`,
      },
    );
    add("act", ["act"], { id, action, input }, (a) => run(ctx, "act", a, opts));
  }
  return tools;
}
