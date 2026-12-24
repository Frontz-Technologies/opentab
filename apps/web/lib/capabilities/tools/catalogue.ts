import { z } from "zod";
import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { registry } from "../registry";
import { offered } from "./offered";

type JsonSchema = {
  properties?: Record<string, unknown>;
  required?: string[];
};

/** What the user may do through the tools, in registry order. */
export function offeredCapabilities(ctx: ExecutionContext): Capability[] {
  return registry.capabilities.filter((c) => offered(ctx, c));
}

/** The call that reaches a capability, as the model writes it. */
export function callOf(cap: Capability): string {
  return `${cap.operation}(${cap.entity}${cap.action ? `, ${cap.action}` : ""})`;
}

/** JSON schema of what the caller sends. */
export function inputSchema(cap: Capability): JsonSchema {
  return z.toJSONSchema(cap.input, {
    io: "input",
    unrepresentable: "any",
  }) as JsonSchema;
}

/** One line for the tool descriptions: the call and its fields, `?` when optional. */
export function catalogueLine(cap: Capability): string {
  const { properties = {}, required = [] } = inputSchema(cap);
  const fields = Object.keys(properties)
    .filter((key) => key !== "id")
    .map((key) => (required.includes(key) ? key : `${key}?`));
  return `${callOf(cap)}: ${fields.join(", ")}`;
}

/** The answer of `describe`: every call on one entity, with its full input schema. */
export function describeEntity(ctx: ExecutionContext, entity: string) {
  return offeredCapabilities(ctx)
    .filter((c) => c.entity === entity)
    .map((c) => ({
      call: callOf(c),
      title: c.title,
      description: c.description,
      effect: c.effect,
      risk: c.risk,
      input: inputSchema(c),
    }));
}
