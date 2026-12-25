import { z } from "zod";
import type { Capability, Operation } from "../core/define";
import type { ExecutionContext } from "../core/context";
import type { Registry } from "../core/registry";
import { registry } from "../registry";
import { offered } from "./offered";

type JsonSchema = {
  properties?: Record<string, unknown>;
  required?: string[];
};

/** What the user may do through the tools, in registry order. */
export function offeredCapabilities(
  ctx: ExecutionContext,
  from: Registry = registry,
): Capability[] {
  return from.capabilities.filter((c) => offered(ctx, c));
}

export type ToolName = Operation | "describe" | "report";

/**
 * The one place that maps a capability to its tool. An `act` that only reads
 * is a `report`, so a tool's hints are true for every call it makes.
 */
export function toolOf(cap: Capability): Exclude<ToolName, "describe"> {
  return cap.operation === "act" && cap.effect === "read"
    ? "report"
    : cap.operation;
}

/** The call that reaches a capability, as the model writes it. */
export function callOf(cap: Capability): string {
  return `${toolOf(cap)}(${cap.entity}${cap.action ? `, ${cap.action}` : ""})`;
}

/** JSON schema of what the caller sends. */
export function inputSchema(cap: Capability): JsonSchema {
  return z.toJSONSchema(cap.input, {
    io: "input",
    unrepresentable: "any",
  }) as JsonSchema;
}

/** One line for the tool descriptions: the call and its fields, `id` first when needed, `?` when optional. */
export function catalogueLine(cap: Capability): string {
  const { properties = {}, required = [] } = inputSchema(cap);
  const keys = Object.keys(properties).filter(
    (key) => key !== "id" || required.includes("id"),
  );
  const fields = [
    ...keys.filter((k) => k === "id"),
    ...keys.filter((k) => k !== "id"),
  ].map((key) => (required.includes(key) ? key : `${key}?`));
  return `${callOf(cap)}: ${fields.join(", ")}`;
}

/**
 * The answer of `describe`: the calls on one entity. An action call shows its
 * schema only when `action` names it, so the ten insights stay small.
 */
export function describeEntity(
  ctx: ExecutionContext,
  entity: string,
  action?: string,
  from: Registry = registry,
) {
  return offeredCapabilities(ctx, from)
    .filter((c) => c.entity === entity && (!action || c.action === action))
    .map((c) => ({
      call: callOf(c),
      title: c.title,
      ...(c.operation === "act" && !action
        ? {}
        : {
            description:
              ctx.channel === "mcp"
                ? (c.mcp?.description ?? c.description)
                : c.description,
            effect: c.effect,
            risk: c.risk,
            input: inputSchema(c),
          }),
    }));
}
