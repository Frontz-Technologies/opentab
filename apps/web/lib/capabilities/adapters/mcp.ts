import type { McpServer } from "@modelcontextprotocol/server";
import type { ExecutionContext } from "../core/context";
import { createExecutor } from "../core/executor";
import type { Registry } from "../core/registry";
import { registry } from "../registry";

const READ_ONLY = {
  readOnlyHint: true,
  openWorldHint: false,
  idempotentHint: true,
} as const;

/**
 * Registers the registry's queries for MCP on a server (`from` is for tests); ctx is closed over,
 * so callers never pass an organisation, user or role. Only queries are
 * served: nothing changing data is. A failing call returns isError with the
 * capability's message, no SQL or ids.
 */
export function registerCapabilityTools(
  server: McpServer,
  ctx: ExecutionContext,
  from: Registry = registry,
): void {
  const execute = createExecutor(from);
  for (const c of from.capabilities) {
    if (c.effect !== "read" || !c.surfaces.includes("mcp")) continue;
    server.registerTool(
      c.name,
      {
        title: c.title,
        description: c.mcp?.description ?? c.description,
        inputSchema: c.input,
        outputSchema: (c.mcp?.output ?? c.output) as typeof c.input,
        annotations: READ_ONLY,
      },
      async (args: unknown) => {
        const result = await execute(c.name, args, ctx);
        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: result.error.message }],
          };
        }
        const output = result.data as Record<string, unknown>;
        return {
          content: [{ type: "text" as const, text: JSON.stringify(output) }],
          structuredContent: output,
        };
      },
    );
  }
}
