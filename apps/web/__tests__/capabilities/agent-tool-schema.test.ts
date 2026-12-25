import { describe, expect, it } from "vitest";
import { asSchema } from "ai";
import { catalogueLine } from "@/lib/capabilities/tools/catalogue";
import { payloadOf } from "@/lib/capabilities/tools/definitions";
import { registry } from "@/lib/capabilities";
import { agentCtx, callTool, toolsFor } from "../helpers/agent-tools";

const ctx = agentCtx();
const tools = toolsFor(ctx);

type Checked = { success: boolean; error?: { message: string } };
const check = async (tool: string, value: unknown): Promise<Checked> => {
  const schema = asSchema(
    (tools[tool] as unknown as { inputSchema: never }).inputSchema,
  );
  return (await schema.validate!(value)) as Checked;
};
const jsonOf = (tool: string) =>
  asSchema((tools[tool] as unknown as { inputSchema: never }).inputSchema)
    .jsonSchema as { properties: Record<string, { enum?: string[] }> };

describe("the tool schemas, as the SDK validates them", () => {
  it("accepts a known call", async () => {
    expect(
      (await check("act", { entity: "insight", action: "get_vat_position" }))
        .success,
    ).toBe(true);
  });

  it("refuses an unknown entity and names the known ones", async () => {
    const r = await check("search", { entity: "ai_settings" });
    expect(r.success).toBe(false);
    expect(r.error!.message).toMatch(/Unknown entity \\*"ai_settings/);
    expect(r.error!.message).toContain("contact");
  });

  it("names the right call when the entity has another operation", async () => {
    const r = await check("update", { entity: "insight" });
    expect(r.success).toBe(false);
    expect(r.error!.message).toContain("act(insight, get_vat_position)");
  });

  it("refuses an unknown action and names the actions", async () => {
    const r = await check("act", { entity: "insight", action: "start" });
    expect(r.success).toBe(false);
    expect(r.error!.message).toMatch(/Unknown action \\*"start/);
    expect(r.error!.message).toContain("act(insight, get_vat_position)");
  });

  it("makes action an enum in the JSON schema", () => {
    expect(jsonOf("act").properties.action.enum).toContain("get_vat_position");
  });

  it("cuts a long echoed name at 64 characters", async () => {
    const r = await check("search", { entity: "x".repeat(200) });
    expect(r.error!.message).not.toContain("x".repeat(65));
    expect(r.error!.message).toContain("x".repeat(64));
  });
});

describe("no capability names for the model", () => {
  it("says the call, not the capability, for a refused input", async () => {
    const failed = (await callTool(tools, "search", {
      entity: "contact",
      input: { query: 5 },
    })) as { error: { message: string } };
    expect(failed.error.message).toContain("search(contact)");
    expect(failed.error.message).not.toContain("search_contacts");
  });

  it("says the call for an action that is not there", async () => {
    const failed = (await callTool(tools, "act", {
      entity: "product",
      action: "x",
    })) as { error: { message: string } };
    expect(failed.error.message).toContain("update(product)");
    expect(failed.error.message).not.toContain("update_product");
  });
});

describe("the catalogue and describe", () => {
  it("shows an id when the call needs one, and `?` for optional fields", () => {
    const update = registry.get("update_product")!;
    expect(catalogueLine(update)).toMatch(/^update\(product\): id, name\?,/);
    expect(catalogueLine(registry.get("create_product")!)).toMatch(
      /^create\(product\): name, /,
    );
  });

  it("names the known entities for an unknown one", async () => {
    const r = (await callTool(tools, "describe", { entity: "nope" })) as {
      error: { message: string };
    };
    expect(r.error.message).toContain('Unknown entity "nope"');
    expect(r.error.message).toContain("product");
  });

  it("gives schemas for one action only, so the insights stay small", async () => {
    const all = (await callTool(tools, "describe", {
      entity: "insight",
    })) as { call: string; input?: unknown }[];
    expect(all.length).toBeGreaterThan(5);
    expect(all.every((c) => c.input === undefined)).toBe(true);
    expect(JSON.stringify(all).length).toBeLessThan(4000);
    const one = (await callTool(tools, "describe", {
      entity: "insight",
      action: "get_vat_position",
    })) as { call: string; input?: unknown }[];
    expect(one).toHaveLength(1);
    expect(one[0].input).toBeDefined();
  });

  it("describes only what is offered on the entity", async () => {
    const r = (await callTool(tools, "describe", { entity: "product" })) as {
      call: string;
    }[];
    expect(r.map((c) => c.call).sort()).toEqual([
      "create(product)",
      "get(product)",
      "search(product)",
      "update(product)",
    ]);
  });

  it("lets the id win over an id inside input", () => {
    expect(
      payloadOf({ entity: "x", id: "a", input: { id: "b", n: 1 } }),
    ).toEqual({ id: "a", n: 1 });
    expect(payloadOf({ entity: "x", input: { n: 1 } })).toEqual({ n: 1 });
  });
});
