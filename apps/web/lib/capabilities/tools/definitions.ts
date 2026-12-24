import { tool, zodSchema } from "ai";
import { z } from "zod";
import type { Operation } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { execute } from "../core/execute";
import type { CapabilityName } from "../registry";
import {
  catalogueLine,
  describeEntity,
  inputSchema,
  offeredCapabilities,
} from "./catalogue";
import { failureFor, toolError } from "./errors";
import { resolve } from "./resolve";

type Args = {
  entity: string;
  id?: string;
  action?: string;
  input?: Record<string, unknown>;
};

const NOT_YET =
  "Changes through the assistant are not available yet. Tell the user to make this change in the app.";

const HELP: Record<Operation | "describe", string> = {
  describe: "Shows every call for one entity with its full input schema.",
  search: "Finds records of an entity. input: the filters.",
  get: "Reads one record, or the entity's only record. id: the record id.",
  create: "Creates a record. input: its fields.",
  update:
    "Changes a record. id: the record id. input: only the fields to change.",
  delete: "Deletes a record. id: the record id.",
  act: "Runs a named action. action: its name. id: only for an action on one record.",
};

/** The call with its id and input as one capability input; the id wins. */
function payloadOf({ id, input }: Args) {
  return { ...input, ...(id === undefined ? {} : { id }) };
}

async function run(ctx: ExecutionContext, operation: Operation, args: Args) {
  const found = resolve(ctx, operation, args.entity, args.action);
  if ("error" in found) return found;
  const { cap } = found;
  if (args.id !== undefined && !inputSchema(cap).properties?.id) {
    return toolError("invalid_input", `${cap.name} takes no id.`);
  }
  if (cap.effect === "write") return toolError("unavailable", NOT_YET);
  const result = await execute(
    cap.name as CapabilityName,
    payloadOf(args),
    ctx,
  );
  return result.ok ? result.data : failureFor(ctx, cap, result.error);
}

const entityEnum = (names: string[]) => z.enum(names as [string, ...string[]]);

/**
 * The seven tools for one user, keyed by name. A tool with nothing to offer is
 * left out. Context is closed over: the model never sends an organisation,
 * user or role. Reads run through `execute`; a write answers "not available
 * yet" until the approval gate exists. `strict` is off: a free `input` object
 * does not fit strict schemas.
 */
export function createGenericTools(
  ctx: ExecutionContext,
): Record<string, unknown> {
  const caps = offeredCapabilities(ctx);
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
    const lines =
      name === "describe"
        ? `Entities: ${entities.join(", ")}`
        : own.map(catalogueLine).join("\n");
    tools[name] = (tool as Function)({
      description: `${HELP[name]}\n${lines}`,
      inputSchema: zodSchema(
        z.object({ entity: entityEnum(entities), ...shape }),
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
    {},
    (a) => describeEntity(ctx, a.entity),
  );
  add("search", ["search"], { input }, (a) => run(ctx, "search", a));
  add("get", ["get"], { id, input }, (a) => run(ctx, "get", a));
  add("create", ["create"], { input }, (a) => run(ctx, "create", a));
  add("update", ["update"], { id, input }, (a) => run(ctx, "update", a));
  add("delete", ["delete"], { id: z.string() }, (a) => run(ctx, "delete", a));
  add("act", ["act"], { id, action: z.string(), input }, (a) =>
    run(ctx, "act", a),
  );
  return tools;
}
