import { tool, zodSchema } from "ai";
import { executeTool } from "../run";
import type { CatalogueTool, ToolContext } from "../types";

/**
 * Tools in the shape the AI SDK expects, keyed by name. The context is
 * closed over here, so the schema the model sees has no org, user or role.
 * `tool()` is called through a cast for the same Zod 4 typing reason as
 * `lib/ai/tools/define-tool.ts`.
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
