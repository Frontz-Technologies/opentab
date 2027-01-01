import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineCapability,
  defineEntity,
  defineRegistry,
  registry,
  type Capability,
} from "@/lib/capabilities";
import {
  FACTS_LATER,
  contractViolations,
} from "../helpers/capability-contract";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const contact = defineEntity({
  name: "contact",
  title: "Contact",
  description: "d",
  singleton: false,
});
const settings = defineEntity({
  name: "settings",
  title: "Settings",
  description: "d",
  singleton: true,
});

function cap(over: Record<string, unknown> = {}): Capability {
  return {
    ...defineCapability({
      name: "create_contact",
      entity: "contact",
      operation: "create",
      effect: "write",
      title: "t",
      description: "d",
      input: z.object({ name: z.string() }),
      output: z.object({ id: z.uuid() }),
      risk: "R1",
      permission: "books.write",
      surfaces: ["web", "agent"],
      facts: async () => ({}),
      handler: async () => ({ id: crypto.randomUUID() }),
    }),
    ...over,
  } as Capability;
}

const check = (...caps: Capability[]) =>
  contractViolations({ entities: [contact, settings], capabilities: caps });

describe("registry contract", () => {
  it("holds for the real registry", () => {
    expect(contractViolations(registry)).toEqual([]);
  });

  it("the list of writes without facts only shrinks", () => {
    // Pinned: add `facts` to a write and lower this number, never raise it.
    expect(FACTS_LATER.length).toBeLessThanOrEqual(8);
    for (const name of FACTS_LATER) {
      expect(registry.get(name)?.facts, name).toBeUndefined();
    }
  });

  it("accepts a well formed set", () => {
    const get = cap({
      name: "get_contact",
      operation: "get",
      effect: "read",
      risk: "R0",
      input: z.object({ id: z.uuid() }),
    });
    expect(check(cap(), get)).toEqual([]);
  });

  it("accepts a hidden capability with no surfaces", () => {
    expect(check(cap({ surfaces: [] }))).toEqual([]);
  });

  it("flags an organisation id in the input, nested too", () => {
    expect(check(cap({ input: z.object({ orgId: z.string() }) }))).toEqual([
      expect.stringContaining("organisation id"),
    ]);
    const nested = z.object({
      filters: z.object({ organisationId: z.string() }),
    });
    expect(check(cap({ input: nested }))).toEqual([
      expect.stringContaining("organisation id"),
    ]);
  });

  it("flags prepare on a db none capability", () => {
    const read = {
      name: "look_thing",
      operation: "act",
      action: "look",
      target: "entity",
      effect: "read",
      risk: "R0",
      db: "none",
    };
    expect(check(cap({ ...read, prepare: async () => 1 }))).toEqual([
      expect.stringContaining("prepare"),
    ]);
    expect(check(cap(read))).toEqual([]);
  });

  it("flags a secret-named input without secretInput, nested too", () => {
    const v = check(cap({ input: z.object({ password: z.string() }) }));
    expect(v).toEqual([expect.stringContaining("secretInput")]);
    const nested = z.object({ auth: z.object({ apiKey: z.string() }) });
    expect(check(cap({ input: nested }))).toEqual([
      expect.stringContaining("secretInput"),
    ]);
  });

  it("accepts secretInput on web only", () => {
    const input = z.object({ password: z.string() });
    expect(check(cap({ input, secretInput: true, surfaces: ["web"] }))).toEqual(
      [],
    );
    expect(
      check(cap({ input, secretInput: true, surfaces: ["web", "agent"] })),
    ).toEqual([expect.stringContaining("web only")]);
  });

  it("requires secretOutput for an output that holds a secret", () => {
    const secret = z.object({ id: z.uuid(), token: z.string() });
    expect(check(cap({ output: secret, surfaces: ["web"] }))).toEqual([
      expect.stringContaining("output holds a secret"),
    ]);
    expect(
      check(cap({ output: secret, secretOutput: true, surfaces: ["web"] })),
    ).toEqual([]);
  });

  it("accepts secretOutput on web only", () => {
    expect(check(cap({ secretOutput: true, surfaces: ["web"] }))).toEqual([]);
    expect(
      check(cap({ secretOutput: true, surfaces: ["web", "agent"] })),
    ).toEqual([expect.stringContaining("secretOutput is web only")]);
  });

  it("flags a record id that is not a uuid unless audit says how it looks", () => {
    const output = z.object({ id: z.string() });
    expect(check(cap({ output }))).toEqual([
      expect.stringContaining("set audit"),
    ]);
    const update = {
      name: "update_thing",
      operation: "update",
      input: z.object({ id: z.string() }),
    };
    expect(check(cap(update))).toEqual([expect.stringContaining("set audit")]);
    expect(
      check(cap({ ...update, audit: () => ({ entityId: null }) })),
    ).toEqual([]);
  });

  it("flags a write on agent or mcp without facts or with no dry run", () => {
    expect(check(cap({ facts: undefined }))).toEqual([
      expect.stringContaining("needs facts"),
    ]);
    expect(check(cap({ facts: undefined, surfaces: ["web"] }))).toEqual([]);
    expect(check(cap({ dryRun: false }))).toEqual([
      expect.stringContaining("dry run"),
    ]);
  });

  it("flags a delete that is R1", () => {
    const del = cap({
      name: "delete_contact",
      operation: "delete",
      input: z.object({ id: z.uuid() }),
    });
    expect(check(del)).toEqual([expect.stringContaining("R2 or R3")]);
    expect(check({ ...del, risk: "R2" } as Capability)).toEqual([]);
  });

  it("flags R3 offered to the agent or mcp", () => {
    expect(check(cap({ risk: "R3", surfaces: ["web", "mcp"] }))).toEqual([
      expect.stringContaining("R3"),
    ]);
  });

  it("flags a read that is not R0 and the other way round", () => {
    const v = check(
      cap({ name: "search_contact", operation: "search", effect: "read" }),
    );
    expect(v).toEqual([expect.stringContaining("R0")]);
  });

  it("flags a missing id, except for a singleton", () => {
    const update = (entity: string) =>
      cap({
        name: "update_thing",
        entity,
        operation: "update",
        input: z.object({ x: z.string() }),
      });
    expect(check(update("contact"))).toEqual([expect.stringContaining('"id"')]);
    expect(check(update("settings"))).toEqual([]);
  });

  it("flags an entity-target act with an id and a record-target act without", () => {
    const act = (target: "record" | "entity", input: z.ZodObject) =>
      cap({
        name: "send_thing",
        operation: "act",
        action: "send",
        target,
        input,
      });
    expect(check(act("entity", z.object({ id: z.uuid() })))).toEqual([
      expect.stringContaining('"id"'),
    ]);
    expect(check(act("record", z.object({})))).toEqual([
      expect.stringContaining('"id"'),
    ]);
    expect(check(act("record", z.object({ id: z.uuid() })))).toEqual([]);
  });

  it("flags a duplicate operation per entity and a wrong effect", () => {
    expect(check(cap(), cap({ name: "add_contact" }))).toEqual([
      expect.stringContaining("more than one create"),
    ]);
    expect(check(cap({ effect: "read", risk: "R0" }))).toEqual([
      expect.stringContaining('effect "write"'),
    ]);
  });

  it("flags a create output without id and an output with a date", () => {
    expect(check(cap({ output: z.object({ name: z.string() }) }))).toEqual([
      expect.stringContaining("id"),
    ]);
    expect(
      check(cap({ output: z.object({ id: z.string(), at: z.date() }) })),
    ).toEqual([expect.stringContaining("JSON-representable")]);
  });

  it("flags a bad name, an unregistered entity", () => {
    const v = check(cap({ name: "Create", entity: "ghost" }));
    expect(v).toHaveLength(2);
  });

  it("rejects duplicates when the registry is built", () => {
    expect(() => defineRegistry([contact], [cap(), cap()])).toThrow(
      "duplicate capability name",
    );
    expect(() => defineRegistry([contact, contact], [])).toThrow(
      "duplicate entity name",
    );
    expect(() => defineRegistry([], [cap()])).toThrow("unknown entity");
  });
});

describe("tools offered to the agent and to MCP", () => {
  const offered = (surface: "agent" | "mcp", effect = "read") =>
    registry.capabilities
      .filter((c) => c.effect === effect && c.surfaces.includes(surface))
      .map((c) => c.name)
      .sort();
  // A new assistant tool is a product decision: add it here on purpose.
  const TOOLS = [
    "get_accountant_checklist",
    "get_expense_breakdown",
    "get_revenue_summary",
    "get_sync_status",
    "get_tax_set_aside",
    "get_vat_position",
    "list_expense_exceptions",
    "list_top_clients",
    "list_unpaid_invoices",
    "search_contacts",
    "search_documents",
  ];

  const MCP_READS = [
    ...TOOLS,
    "get_product",
    "search_expense_categories",
    "search_products",
  ].sort();

  it("are the ten insight tools and the contact search, and nothing else", () => {
    // The chat alone also reads one contact in full.
    expect(offered("agent")).toEqual([...MCP_READS, "get_contact"].sort());
    expect(offered("mcp")).toEqual(MCP_READS);
  });

  it("AC-1.6 keep company details and numbering off MCP: only these writes have the surface", () => {
    expect(offered("mcp", "write")).toEqual([
      "create_contact",
      "create_product",
      "set_expense_category_active",
      "update_contact",
      "update_product",
    ]);
  });
});
