import type { McpServer } from "@modelcontextprotocol/server";
import type { ExecutionContext } from "../core/context";
import type { Registry } from "../core/registry";
import { registry } from "../registry";
import { genericDefinitions } from "../tools/definitions";
import { hintsOf } from "../tools/hints";

/**
 * Context is closed over, so callers never pass an organisation, user or role.
 * A failing call returns no SQL, ids or stack.
 */
export function registerCapabilityTools(
  server: McpServer,
  ctx: ExecutionContext,
  from: Registry = registry,
): void {
  for (const def of genericDefinitions(ctx, from)) {
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.input,
        annotations: hintsOf(def.name, def.caps),
      },
      async (args: unknown) => {
        const out = await def.run(args as never);
        const failed = "error" in out;
        const body = failed ? out : out.data;
        const content = [{ type: "text" as const, text: JSON.stringify(body) }];
        return failed
          ? { isError: true, content }
          : { content, structuredContent: body as never };
      },
    );
  }
}
