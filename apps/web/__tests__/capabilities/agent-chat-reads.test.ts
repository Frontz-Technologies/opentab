import { describe, expect, it } from "vitest";
import { asSchema } from "ai";
import { createGenericTools, readRegistry, registry } from "@/lib/capabilities";
import { offered } from "@/lib/capabilities/tools/offered";
import { agentCtx } from "../helpers/agent-tools";

/** The chat's tools: reads only, until its writes go through the gate. */
const chatTools = (role: "owner" | "member" | "accountant" = "owner") =>
  createGenericTools(agentCtx(role), readRegistry) as Record<
    string,
    { description: string; inputSchema: never }
  >;

const validate = async (tool: string, value: unknown) => {
  const schema = asSchema(chatTools()[tool].inputSchema);
  return (await schema.validate!(value)) as {
    success: boolean;
    error?: { message: string };
  };
};

describe("the chat reads through the shared tools", () => {
  it("offers no write call to any role, whatever the role may write", () => {
    for (const role of ["owner", "member", "accountant"] as const) {
      const tools = chatTools(role);
      expect(Object.keys(tools).sort(), role).toEqual([
        "describe",
        "get",
        "report",
        "search",
      ]);
      const text = Object.values(tools)
        .map((t) => t.description)
        .join("\n");
      expect(text, role).not.toMatch(/^(create|update|delete)\(/m);
    }
  });

  it("leaves the writes of the same member in the full set", () => {
    const names = Object.keys(createGenericTools(agentCtx("member")));
    expect(names).toEqual(expect.arrayContaining(["create", "update"]));
  });

  it("describes an entity without its writes", async () => {
    const tools = chatTools() as never as Record<
      string,
      { execute: (a: unknown, o: unknown) => Promise<{ call: string }[]> }
    >;
    const calls = await tools.describe.execute({ entity: "product" }, {});
    expect(calls.map((c) => c.call).sort()).toEqual([
      "get(product)",
      "search(product)",
    ]);
  });

  it("refuses an argument it does not know, by name", async () => {
    const r = await validate("search", { entity: "contact", orgId: "x" });
    expect(r.success).toBe(false);
    expect(r.error!.message).toContain("orgId");
    const r2 = await validate("report", {
      entity: "insight",
      action: "get_vat_position",
      role: "owner",
    });
    expect(r2.success).toBe(false);
    expect(r2.error!.message).toContain("role");
  });

  it("states that no other argument is allowed, in every tool schema", () => {
    const tools = chatTools();
    const schemas = Object.values(tools).map(
      (t) =>
        asSchema(t.inputSchema).jsonSchema as {
          additionalProperties?: unknown;
        },
    );
    expect(schemas).toHaveLength(4);
    for (const json of schemas) expect(json.additionalProperties).toBe(false);
  });

  it("opens the contact read to the chat only, and the product and category reads to the chat and MCP", () => {
    const agent = agentCtx("owner");
    const mcp = { ...agent, channel: "mcp" as const };
    const chatOnly = ["get_contact"];
    const both = [
      "search_products",
      "get_product",
      "search_expense_categories",
    ];
    for (const name of [...chatOnly, ...both]) {
      expect(offered(agent, registry.get(name)!), name).toBe(true);
    }
    for (const name of chatOnly) {
      expect(offered(mcp, registry.get(name)!), name).toBe(false);
    }
    for (const name of both) {
      expect(offered(mcp, registry.get(name)!), name).toBe(true);
    }
  });
});
