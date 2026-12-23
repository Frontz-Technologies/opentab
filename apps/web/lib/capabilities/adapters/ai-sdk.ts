import { tool, zodSchema } from "ai";
import type { ExecutionContext } from "../core/context";
import { execute } from "../core/execute";
import { registry, type CapabilityName } from "../registry";

/**
 * The registry's queries for `ctx.channel`, in the AI SDK shape, keyed by
 * name. Context is closed over, so the model's schema has no org, user or
 * role. A failure throws the error message, which carries no SQL or ids.
 * `tool()` is cast for Zod 4 typing.
 */
export function toAiSdkTools(ctx: ExecutionContext): Record<string, unknown> {
  return Object.fromEntries(
    registry.capabilities
      .filter((c) => c.effect === "read" && c.surfaces.includes(ctx.channel))
      .map((c) => [
        c.name,
        (tool as Function)({
          description: c.description,
          inputSchema: zodSchema(c.input),
          execute: async (input: unknown) => {
            const result = await execute(c.name as CapabilityName, input, ctx);
            if (!result.ok) throw new Error(result.error.message);
            return result.data;
          },
        }),
      ]),
  );
}
