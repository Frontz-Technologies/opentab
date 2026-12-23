import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import {
  defineCatalogueTool,
  registerCatalogueTools,
  catalogueTools,
  type CatalogueTool,
  type ToolContext,
} from "@/lib/tool-catalogue";

const ctx = {
  principal: { orgId: "org", userId: "user" },
} as unknown as ToolContext;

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

function tool(handler: () => Promise<unknown>): CatalogueTool {
  return defineCatalogueTool({
    name: "demo_tool",
    title: "Demo",
    description: "Demo",
    inputSchema: z.object({}),
    outputSchema: z.object({ n: z.number() }),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      idempotentHint: true,
    },
    handler: handler as never,
  });
}

describe("registerCatalogueTools", () => {
  it("passes title, description, schemas and the read-only annotations", () => {
    const { server, registered } = fakeServer();
    registerCatalogueTools(
      server as never,
      [tool(async () => ({ n: 1 }))],
      ctx,
    );
    const { config } = registered.get("demo_tool")!;
    expect(config.title).toBe("Demo");
    expect(config.annotations.readOnlyHint).toBe(true);
    expect(config.outputSchema).toBeDefined();
  });

  it("refuses a definition that is not read-only, before serving anything", () => {
    const { server } = fakeServer();
    const writer = {
      ...tool(async () => ({ n: 1 })),
      annotations: { readOnlyHint: false },
    } as unknown as CatalogueTool;
    expect(() =>
      registerCatalogueTools(server as never, [writer], ctx),
    ).toThrow(/read-only/);
    expect(server.registerTool).not.toHaveBeenCalled();
  });

  it("every tool in the catalogue is read-only", () => {
    const { server } = fakeServer();
    expect(() =>
      registerCatalogueTools(server as never, catalogueTools, ctx),
    ).not.toThrow();
  });

  it("returns the output as structured content and as the same JSON text", async () => {
    const { server, registered } = fakeServer();
    registerCatalogueTools(
      server as never,
      [tool(async () => ({ n: 7 }))],
      ctx,
    );
    const res = await registered.get("demo_tool")!.handler({});
    expect(res.structuredContent).toEqual({ n: 7 });
    expect(res.content).toEqual([{ type: "text", text: '{"n":7}' }]);
    expect(res.isError).toBeUndefined();
  });

  it("maps a failing handler to a neutral error and does not break the next call", async () => {
    const { server, registered } = fakeServer();
    let calls = 0;
    registerCatalogueTools(
      server as never,
      [
        tool(async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error(
              'select * from invoice where org_id = "11111111-1111-4111-8111-111111111111"',
            );
          }
          return { n: 2 };
        }),
      ],
      ctx,
    );
    const { handler } = registered.get("demo_tool")!;
    const failed = await handler({});
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toMatch(/select|11111111/);
    const next = await handler({});
    expect(next.structuredContent).toEqual({ n: 2 });
  });

  it("reports bad input with the catalogue's message", async () => {
    const { server, registered } = fakeServer();
    const strict = defineCatalogueTool({
      name: "strict_tool",
      title: "Strict",
      description: "Strict",
      inputSchema: z.object({ count: z.number().optional() }),
      outputSchema: z.object({ n: z.number() }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        idempotentHint: true,
      },
      handler: async () => ({ n: 1 }),
    });
    registerCatalogueTools(server as never, [strict], ctx);
    const res = await registered
      .get("strict_tool")!
      .handler({ count: "not a number" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^invalid_input/);
  });
});
