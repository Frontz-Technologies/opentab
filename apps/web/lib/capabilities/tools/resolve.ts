import type { Capability, Operation } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { callOf, offeredCapabilities } from "./catalogue";
import { toolError, type ToolError } from "./errors";

/**
 * The one capability a call reaches, or an error that says what to call
 * instead. An entity the user may not use is "unknown", so nothing leaks.
 */
export function resolve(
  ctx: ExecutionContext,
  operation: Operation,
  entity: string,
  action?: string,
): { cap: Capability } | ToolError {
  const all = offeredCapabilities(ctx);
  const ofEntity = all.filter((c) => c.entity === entity);
  if (!ofEntity.length) {
    const names = [...new Set(all.map((c) => c.entity))].join(", ");
    return toolError(
      "invalid_input",
      `Unknown entity "${entity}". Entities: ${names}.`,
    );
  }
  const cap = ofEntity.find(
    (c) =>
      c.operation === operation && (operation !== "act" || c.action === action),
  );
  if (cap) return { cap };
  return toolError(
    "invalid_input",
    `${operation} does not work for ${entity}${action ? ` with action "${action}"` : ""}. You can call: ${ofEntity.map(callOf).join("; ")}.`,
  );
}
