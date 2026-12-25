import type { Capability, Operation } from "../core/define";
import type { ExecutionContext } from "../core/context";
import { callOf, offeredCapabilities } from "./catalogue";
import type { ToolOptions } from "./offered";
import { toolError, type ToolError } from "./errors";

/** A name from the model, cut for an error text. */
export const echo = (value: unknown) => String(value).slice(0, 64);

/**
 * Why a call reaches nothing, and what to call instead. An entity the user
 * may not use is "unknown", so nothing leaks.
 */
export function refusal(
  ctx: ExecutionContext,
  operation: string,
  entity: unknown,
  action?: unknown,
  opts: ToolOptions = {},
): string {
  const all = offeredCapabilities(ctx, opts);
  const ofEntity = all.filter((c) => c.entity === entity);
  if (!ofEntity.length) {
    const names = [...new Set(all.map((c) => c.entity))].join(", ");
    return `Unknown entity "${echo(entity)}". Entities: ${names}.`;
  }
  const withAction = action ? ` with action "${echo(action)}"` : "";
  return `${operation} does not work for ${entity}${withAction}. You can call: ${ofEntity.map(callOf).join("; ")}.`;
}

/** The one capability a call reaches, or an error that says what to call instead. */
export function resolve(
  ctx: ExecutionContext,
  operation: Operation,
  entity: string,
  action?: string,
  opts: ToolOptions = {},
): { cap: Capability } | ToolError {
  const cap = offeredCapabilities(ctx, opts).find(
    (c) =>
      c.entity === entity &&
      c.operation === operation &&
      (operation !== "act" || c.action === action),
  );
  if (cap) return { cap };
  return toolError(
    "invalid_input",
    refusal(ctx, operation, entity, action, opts),
  );
}
