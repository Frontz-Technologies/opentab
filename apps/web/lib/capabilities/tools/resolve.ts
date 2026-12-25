import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";
import type { Registry } from "../core/registry";
import { registry } from "../registry";
import {
  callOf,
  offeredCapabilities,
  toolOf,
  type ToolName,
} from "./catalogue";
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
  from: Registry = registry,
): string {
  const all = offeredCapabilities(ctx, from);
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
  tool: Exclude<ToolName, "describe">,
  entity: string,
  action?: string,
  from: Registry = registry,
): { cap: Capability } | ToolError {
  const cap = offeredCapabilities(ctx, from).find(
    (c) =>
      c.entity === entity &&
      toolOf(c) === tool &&
      (c.action === undefined || c.action === action),
  );
  if (cap) return { cap };
  return toolError("invalid_input", refusal(ctx, tool, entity, action, from));
}
