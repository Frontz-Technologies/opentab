import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";
import type { CapabilityErrorDto } from "../core/errors";
import type { Registry } from "../core/registry";
import { registry } from "../registry";
import { callOf, inputSchema } from "./catalogue";
import { offered } from "./offered";

/** What a tool returns when a call fails: the model can correct itself from it. */
export type ToolError = {
  error: Omit<CapabilityErrorDto, "nextActions"> & {
    nextActions?: string[];
    schema?: unknown;
  };
};

export const toolError = (
  code: CapabilityErrorDto["code"],
  message: string,
): ToolError => ({ error: { code, message } });

/**
 * A capability failure for the model: next actions are calls of the generic
 * tools, never capability names, and a refused input comes with the schema.
 */
export function failureFor(
  ctx: ExecutionContext,
  cap: Capability,
  dto: CapabilityErrorDto,
  from: Registry = registry,
): ToolError {
  const { nextActions, message, ...rest } = dto;
  const calls = (nextActions ?? []).flatMap((name) => {
    const next = from.get(name);
    return next && offered(ctx, next) ? [callOf(next)] : [];
  });
  return {
    error: {
      ...rest,
      message: message.replaceAll(cap.name, callOf(cap)),
      ...(calls.length ? { nextActions: calls } : {}),
      ...(dto.code === "invalid_input" ? { schema: inputSchema(cap) } : {}),
    },
  };
}
