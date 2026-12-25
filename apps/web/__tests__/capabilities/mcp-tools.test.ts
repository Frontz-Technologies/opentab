import { describe, it, expect, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", async (orig) => ({
  ...(await orig<typeof import("@/lib/logging")>()),
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
  }),
}));
import { z } from "zod";
import {
  defineCapability,
  defineEntity,
  defineRegistry,
  registry,
  type Capability,
} from "@/lib/capabilities";
import { toolOf } from "@/lib/capabilities/tools/catalogue";
import { hintsOf } from "@/lib/capabilities/tools/hints";
import { offered } from "@/lib/capabilities/tools/offered";
import { ctxOn, serveTools } from "../helpers/mcp-tools";

const entity = (name: string, singleton = false) =>
  defineEntity({ name, title: name, description: "x", singleton });
const base = {
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "T",
  description: "chat text",
} as const;
const ID = "44444444-4444-4444-8444-444444444444";

const caps: Capability[] = [
  defineCapability({
    ...base,
    name: "demo_report",
    entity: "insight",
    operation: "act",
    action: "demo",
    target: "entity",
    effect: "read",
    input: z.object({}),
    output: z.object({ n: z.number() }),
    handler: async () => ({ n: 1 }),
  }),
  defineCapability({
    ...base,
    name: "search_gadgets",
    entity: "gadget",
    operation: "search",
    effect: "read",
    input: z.object({ q: z.string().optional() }),
    output: z.object({ gadgets: z.array(z.string()) }),
    handler: async () => ({ gadgets: [] }),
  }),
  defineCapability({
    ...base,
    name: "get_gadget",
    entity: "gadget",
    operation: "get",
    effect: "read",
    input: z.object({ id: z.uuid() }),
    output: z.object({ id: z.string(), name: z.string() }),
    mcp: { output: z.object({ id: z.string() }) },
    handler: async () => ({ id: ID, name: "secret name" }),
  }),
  defineCapability({
    ...base,
    name: "get_widget",
    entity: "widget",
    operation: "get",
    effect: "read",
    input: z.object({ id: z.uuid() }),
    output: z.object({ id: z.string(), name: z.string() }),
    mcp: { description: "mcp text" },
    handler: async () => ({ id: ID, name: "w" }),
  }),
  defineCapability({
    ...base,
    name: "create_widget",
    facts: async () => ({}),
    entity: "widget",
    operation: "create",
    effect: "write",
    risk: "R1",
    permission: "books.write",
    input: z.object({ name: z.string() }),
    output: z.object({ id: z.string() }),
    handler: async () => ({ id: ID }),
  }),
  defineCapability({
    ...base,
    name: "update_widget",
    facts: async () => ({}),
    entity: "widget",
    operation: "update",
    effect: "write",
    risk: "R1",
    permission: "books.write",
    input: z.object({ id: z.uuid(), name: z.string().optional() }),
    output: z.object({ id: z.string() }),
    handler: async () => ({ id: ID }),
  }),
  defineCapability({
    ...base,
    name: "ship_widget",
    facts: async () => ({}),
    entity: "widget",
    operation: "act",
    action: "ship",
    target: "record",
    effect: "write",
    risk: "R2",
    permission: "books.write",
    input: z.object({ id: z.uuid() }),
    output: z.object({ id: z.string() }),
    handler: async () => ({ id: ID }),
  }),
];
const tag = z.object({ t: z.string() });
const thing = z.object({ id: z.string(), tags: z.array(tag) });
const nested = defineCapability({
  ...base,
  name: "search_things",
  entity: "thing",
  operation: "search",
  effect: "read",
  input: z.object({ extra: z.boolean().optional() }),
  output: z.object({
    things: z.array(
      thing.extend({ tags: z.array(tag.extend({ u: z.string().optional() })) }),
    ),
  }),
  mcp: { output: z.object({ things: z.array(thing) }) },
  handler: async (_ctx, { extra }) => ({
    things: [{ id: "a", tags: [{ t: "x", ...(extra ? { u: "s" } : {}) }] }],
  }),
});
const from = defineRegistry(
  [
    entity("insight", true),
    entity("gadget"),
    entity("widget"),
    entity("thing"),
  ],
  [...caps, nested],
);

describe("generic tools over MCP", () => {
  it("AC-1.1 serves every read through describe, search, get or report, and no named tool", () => {
    const real = serveTools(ctxOn("mcp"));
    expect(real.names).toEqual(["describe", "search", "get", "report"]);
    const ctx = ctxOn("mcp");
    for (const cap of registry.capabilities) {
      if (!cap.surfaces.includes("mcp") || cap.effect !== "read") continue;
      expect(offered(ctx, cap), cap.name).toBe(true);
      expect(["search", "get", "report"]).toContain(toolOf(cap));
    }
    const report = real.registered.get("report")!.config.description;
    expect(report).toContain("report(insight, get_revenue_summary)");
  });

  it("AC-1.1 keeps act for writes: no read is under act, every insight under report", () => {
    const ctx = ctxOn("agent");
    const act = serveTools(ctx, from).registered.get("act")!.config.description;
    for (const cap of registry.capabilities.filter(
      (c) => c.entity === "insight",
    )) {
      expect(toolOf(cap)).toBe("report");
      expect(act).not.toContain(`act(insight`);
    }
    for (const cap of registry.capabilities) {
      if (toolOf(cap) === "act") expect(cap.effect, cap.name).toBe("write");
    }
  });

  it("AC-1.1 a wrong act call for a report names the right call", async () => {
    const { call } = serveTools(ctxOn("agent"), from);
    const { body } = await call("act", { entity: "insight", action: "demo" });
    expect(body.error.message).toContain("report(insight, demo)");
  });

  it("AC-1.7 hides every write from a client, even for an owner", async () => {
    const real = serveTools(ctxOn("mcp"));
    expect(real.names).not.toContain("create");
    expect(real.names).not.toContain("update");
    expect(real.names).not.toContain("act");
    const fixture = serveTools(ctxOn("mcp"), from);
    expect(fixture.names).toEqual(["describe", "search", "get", "report"]);
    const { body } = await fixture.call("describe", { entity: "widget" });
    expect(JSON.stringify(body)).not.toMatch(/create\(|update\(|ship/);
    for (const c of caps.filter((w) => w.effect === "write")) {
      expect(offered(ctxOn("mcp"), c), c.name).toBe(false);
      expect(offered(ctxOn("agent"), c), c.name).toBe(true);
    }
  });

  it("AC-1.2 sends the hints of the capabilities behind each tool", () => {
    const { registered } = serveTools(ctxOn("agent"), from);
    const risks = (t: string) =>
      caps.filter((c) => toolOf(c) === t && offered(ctxOn("agent"), c));
    expect([...registered.keys()]).toEqual([
      "describe",
      "search",
      "get",
      "report",
      "create",
      "update",
      "act",
    ]);
    for (const [name, { config }] of registered) {
      const tool = name as Parameters<typeof hintsOf>[0];
      expect(config.annotations).toEqual(
        hintsOf(tool, name === "describe" ? [] : risks(name)),
      );
    }
    expect(registered.get("act")!.config.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(registered.get("create")!.config.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(registered.get("get")!.config.annotations).toMatchObject({
      readOnlyHint: true,
    });
  });

  it("AC-1.5 answers a refused call with isError, fields, schema and next calls", async () => {
    const { call } = serveTools(ctxOn("mcp"));
    const { res, body } = await call("search", {
      entity: "contact",
      input: { query: 5 },
    });
    expect(res.isError).toBe(true);
    expect(body.error.code).toBe("invalid_input");
    expect(body.error.issues[0].path).toBe("query");
    expect(Object.keys(body.error.schema.properties)).toContain("query");
    expect(JSON.stringify(body)).not.toMatch(/search_contacts|select |at /);
    const unknown = await call("get", { entity: "contact", id: ID });
    expect(unknown.res.isError).toBe(true);
    expect(unknown.body.error.message).toContain("search(contact)");
  });

  it("AC-1.5 answers a handler that throws with a neutral error", async () => {
    const boom = defineCapability({
      ...base,
      name: "search_boom",
      entity: "gadget",
      operation: "search",
      effect: "read",
      input: z.object({}),
      output: z.object({}),
      handler: async () => {
        throw new Error("select * from invoice where org = 'x'");
      },
    });
    const { call } = serveTools(
      ctxOn("mcp"),
      defineRegistry([entity("gadget")], [boom]),
    );
    const { res, body } = await call("search", { entity: "gadget" });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/select|invoice/);
  });

  it("AC-1.8 refuses an answer with a field that mcp.output does not name", async () => {
    const { call } = serveTools(ctxOn("mcp"), from);
    const leaky = await call("get", { entity: "gadget", id: ID });
    expect(leaky.res.isError).toBe(true);
    expect(leaky.body.error.code).toBe("internal");
    expect(JSON.stringify(leaky.body)).not.toContain("secret name");
    const fine = await call("get", { entity: "widget", id: ID });
    expect(fine.res.isError).toBeUndefined();
    expect(fine.body).toEqual({ id: ID, name: "w" });
    expect(fine.res.structuredContent).toEqual({ id: ID, name: "w" });
  });

  it("AC-1.8 finds an extra field inside an array of objects, and passes one without", async () => {
    const { call } = serveTools(ctxOn("mcp"), from);
    const leaky = await call("search", {
      entity: "thing",
      input: { extra: true },
    });
    expect(leaky.res.isError).toBe(true);
    expect(JSON.stringify(leaky.body)).not.toContain('"s"');
    const fine = await call("search", { entity: "thing", input: {} });
    expect(fine.body.things[0].tags).toEqual([{ t: "x" }]);
  });

  it("AC-1.8 logs the capability name when an answer does not match, and no data", async () => {
    warn.mockClear();
    await serveTools(ctxOn("mcp"), from).call("get", {
      entity: "gadget",
      id: ID,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls[0]);
    expect(logged).toContain("get_gadget");
    expect(logged).not.toContain("secret name");
  });

  it("a failed call does not break the next one", async () => {
    const { call } = serveTools(ctxOn("mcp"), from);
    expect((await call("get", { entity: "gadget", id: ID })).res.isError).toBe(
      true,
    );
    const next = await call("get", { entity: "widget", id: ID });
    expect(next.res.isError).toBeUndefined();
    expect(next.body.id).toBe(ID);
  });

  it("names no organisation id in an error", async () => {
    const { call } = serveTools(ctxOn("mcp"), from);
    const bad = await call("get", { entity: "widget", id: "not-a-uuid" });
    expect(bad.res.isError).toBe(true);
    expect(JSON.stringify(bad.body)).not.toContain("11111111");
  });

  it("tells the model to call describe first and not to pick between equal records", () => {
    const { registered } = serveTools(ctxOn("mcp"), from);
    for (const name of ["search", "report"]) {
      expect(registered.get(name)!.config.description, name).toMatch(
        /describe/i,
      );
    }
    expect(registered.get("search")!.config.description).toMatch(
      /do not pick/i,
    );
  });

  it("refuses an argument beside input and names the key and where it belongs", async () => {
    const strict = registerSchema(ctxOn("mcp"));
    const r = strict.safeParse({ entity: "gadget", q: "x" });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error!.issues)).toMatch(/q.*input|input.*q/);
  });

  it("AC-1.8 does not check the answer on the chat channel", async () => {
    const { call } = serveTools(ctxOn("agent"), from);
    const { body } = await call("get", { entity: "gadget", id: ID });
    expect(body).toEqual({ id: ID, name: "secret name" });
  });

  it("describe shows the MCP text to a client and the chat text to the chat", async () => {
    const text = async (channel: "mcp" | "agent") =>
      JSON.stringify(
        (
          await serveTools(ctxOn(channel), from).call("describe", {
            entity: "widget",
            action: undefined,
          })
        ).body,
      );
    expect(await text("mcp")).toContain("mcp text");
    expect(await text("mcp")).not.toContain("chat text");
    expect(await text("agent")).toContain("chat text");
  });
});

function registerSchema(ctx: ReturnType<typeof ctxOn>) {
  return serveTools(ctx, from).registered.get("search")!.config.inputSchema;
}
