import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { mcpTools } from "./helpers/tool-catalogue-db";
import {
  buildContext,
  defineCapability,
  defineEntity,
  defineRegistry,
  registerCapabilityTools,
  type Capability,
} from "@/lib/capabilities";

const ORG = "11111111-1111-4111-8111-111111111111";
// A database that only opens and closes the tenant transaction.
const stubDb = {
  transaction: (fn: (tx: unknown) => unknown) =>
    fn({ execute: async () => [] }),
} as never;
const ctx = buildContext({
  principal: { orgId: ORG, userId: "user", role: "owner", demo: false },
  channel: "mcp",
  actor: { kind: "mcp_client", clientId: "client-1" },
  countryCode: null,
  baseCurrency: "EUR",
  locale: "en",
  db: stubDb,
});
const insight = defineEntity({
  name: "insight",
  title: "Insight",
  description: "x",
  singleton: true,
});

function fakeServer() {
  const registered = new Map<
    string,
    { config: Record<string, any>; handler: (args: unknown) => Promise<any> }
  >();
  return {
    registered,
    server: {
      registerTool: vi.fn(
        (name: string, config: Record<string, any>, handler: any) => {
          registered.set(name, { config, handler });
        },
      ),
    },
  };
}

function tool(
  handler: () => Promise<unknown>,
  over: Partial<Pick<Capability, "effect" | "surfaces">> = {},
  input = z.object({ count: z.number().optional() }),
): Capability {
  return defineCapability({
    name: "demo_tool",
    entity: "insight",
    operation: "act",
    action: "demo_tool",
    target: "entity",
    effect: over.effect ?? "read",
    risk: "R0",
    permission: "books.read",
    surfaces: over.surfaces ?? ["web", "agent", "mcp"],
    title: "Demo",
    description: "Demo",
    input,
    output: z.object({ n: z.number() }),
    handler: handler as never,
  });
}

/** A server with the given tools registered through a throwaway registry. */
function serve(...tools: Capability[]) {
  const { server, registered } = fakeServer();
  const from = defineRegistry([insight], tools);
  registerCapabilityTools(server as never, ctx, from);
  return { server, registered };
}

describe("registerCapabilityTools", () => {
  it("passes title, description, schemas and the read-only annotations", () => {
    const { registered } = serve(tool(async () => ({ n: 1 })));
    const { config } = registered.get("demo_tool")!;
    expect(config.title).toBe("Demo");
    expect(config.annotations.readOnlyHint).toBe(true);
    expect(config.outputSchema).toBeDefined();
  });

  it("serves queries on the mcp surface only, never a command", () => {
    const { server } = serve(tool(async () => ({ n: 1 }), { effect: "write" }));
    expect(server.registerTool).not.toHaveBeenCalled();
    const web = serve(tool(async () => ({ n: 1 }), { surfaces: ["web"] }));
    expect(web.server.registerTool).not.toHaveBeenCalled();
  });

  it("serves every registry query for mcp", () => {
    const { server } = fakeServer();
    registerCapabilityTools(server as never, ctx);
    expect(server.registerTool).toHaveBeenCalledTimes(mcpTools.length);
  });

  it("returns the output as structured content and as the same JSON text", async () => {
    const { registered } = serve(tool(async () => ({ n: 7 })));
    const res = await registered.get("demo_tool")!.handler({});
    expect(res.structuredContent).toEqual({ n: 7 });
    expect(res.content).toEqual([{ type: "text", text: '{"n":7}' }]);
    expect(res.isError).toBeUndefined();
  });

  it("maps a failing handler to a neutral error and does not break the next call", async () => {
    let calls = 0;
    const { registered } = serve(
      tool(async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error(`select * from invoice where org_id = "${ORG}"`);
        }
        return { n: 2 };
      }),
    );
    const { handler } = registered.get("demo_tool")!;
    const failed = await handler({});
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toMatch(/select|11111111/);
    const next = await handler({});
    expect(next.structuredContent).toEqual({ n: 2 });
  });

  it("reports bad input with the capability's message", async () => {
    const { registered } = serve(tool(async () => ({ n: 1 })));
    const res = await registered
      .get("demo_tool")!
      .handler({ count: "not a number" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Invalid input/);
  });
});
