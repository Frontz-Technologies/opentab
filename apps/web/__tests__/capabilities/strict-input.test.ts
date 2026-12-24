import { describe, expect, it } from "vitest";
import { z } from "zod";
import { registry } from "@/lib/capabilities";

type Node = Record<string, unknown>;

/** Paths of every object in a JSON schema that does not refuse unknown fields. */
function openObjects(node: unknown, path = "input"): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((n, i) => openObjects(n, `${path}[${i}]`));
  }
  if (typeof node !== "object" || node === null) return [];
  const n = node as Node;
  const found: string[] = [];
  if (n.properties && n.additionalProperties !== false) found.push(path);
  for (const [k, v] of Object.entries(n)) {
    if (k === "properties") {
      for (const [name, sub] of Object.entries(v as Node)) {
        found.push(...openObjects(sub, `${path}.${name}`));
      }
    } else if (k !== "additionalProperties") {
      found.push(...openObjects(v, `${path}.${k}`));
    }
  }
  return found;
}

/**
 * Capabilities offered to the agent or MCP whose input still drops unknown
 * fields in silence. The list only shrinks: make the input a strict object.
 */
const NOT_YET_STRICT = new Set([
  "update_profile",
  "update_user_preferences",
  "update_invoice_numbering",
  "get_accountant_checklist",
  "get_expense_breakdown",
  "get_revenue_summary",
  "get_sync_status",
  "get_tax_set_aside",
  "get_vat_position",
  "list_expense_exceptions",
  "list_top_clients",
  "list_unpaid_invoices",
  "search_documents",
]);

const outside = registry.capabilities.filter((c) =>
  c.surfaces.some((s) => s === "agent" || s === "mcp"),
);

describe("strict inputs on agent and MCP", () => {
  it("refuse unknown fields at every level, except the listed ones", () => {
    const open = outside
      .filter((c) => !NOT_YET_STRICT.has(c.name))
      .map((c) => ({
        name: c.name,
        open: openObjects(z.toJSONSchema(c.input, { io: "input" })),
      }))
      .filter((c) => c.open.length > 0);
    expect(open).toEqual([]);
  });

  it("keeps the exemption list honest", () => {
    const stillOpen = outside
      .filter((c) => NOT_YET_STRICT.has(c.name))
      .filter(
        (c) => openObjects(z.toJSONSchema(c.input, { io: "input" })).length > 0,
      )
      .map((c) => c.name);
    expect([...NOT_YET_STRICT].filter((n) => !stillOpen.includes(n))).toEqual(
      [],
    );
  });

  it("sees an open nested object", () => {
    const schema = z.toJSONSchema(
      z.strictObject({ a: z.array(z.object({ b: z.string() })) }),
      { io: "input" },
    );
    expect(openObjects(schema)).toEqual(["input.a.items"]);
  });
});
