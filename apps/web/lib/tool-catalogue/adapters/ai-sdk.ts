import { tool, zodSchema } from "ai";
import { executeTool } from "../run";
import type { CatalogueTool, ToolContext } from "../types";

/**
 * Tools in the AI SDK shape, keyed by name. Context is closed over, so the
 * model's schema has no org, user or role. `tool()` is cast for Zod 4 typing.
 */
export function toAiSdkTools(
  tools: readonly CatalogueTool[],
  ctx: ToolContext,
): Record<string, unknown> {
  return Object.fromEntries(
    tools.map((t) => [
      t.name,
      (tool as Function)({
        description: t.description,
        inputSchema: zodSchema(t.inputSchema),
        execute: (input: unknown) => executeTool(t, ctx, input),
      }),
    ]),
  );
}
