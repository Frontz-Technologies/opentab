import type { McpServer } from "@modelcontextprotocol/server";
import { executeTool } from "../run";
import { ToolError, type CatalogueTool, type ToolContext } from "../types";

/**
 * Registers catalogue tools on an MCP server. The context is closed over, so
 * a caller never sends an organisation, user or role. Throws at once for a
 * tool that is not marked read-only: nothing that could change data may be
 * served over MCP. A failing call returns `isError` with the catalogue's own
 * message (no SQL, ids or stack) and touches no other call.
 */
export function registerCatalogueTools(
  server: McpServer,
  tools: readonly CatalogueTool[],
  ctx: ToolContext,
): void {
  for (const tool of tools) {
    if (tool.annotations.readOnlyHint !== true) {
      throw new Error(`MCP: tool ${tool.name} is not marked read-only`);
    }
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      async (args: unknown) => {
        try {
          const output = (await executeTool(tool, ctx, args)) as Record<
            string,
            unknown
          >;
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output) }],
            structuredContent: output,
          };
        } catch (e) {
          const message =
            e instanceof ToolError
              ? e.message
              : `${tool.name} could not be completed`;
          return {
            isError: true,
            content: [{ type: "text" as const, text: message }],
          };
        }
      },
    );
  }
}
