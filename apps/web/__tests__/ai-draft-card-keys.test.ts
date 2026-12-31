import { describe, expect, it, vi } from "vitest";
import { buildToolContext } from "./helpers/tool-catalogue-db";
import {
  SHOWN_INPUT_KEYS,
  SHOWN_LINE_KEYS,
} from "@/components/ai/draft-input-list";

// An expense is not here: its card is the diff of the stored proposal, which
// `capabilities/proposal-facts.test.ts` holds to every input field.
// Everything a draft tool accepts is on the approval card, so the draft that
// is saved cannot differ from what the user saw. A field added to a tool
// without a place on the card fails here.

vi.mock("@/lib/reports/queries", () => ({}));
vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: vi.fn(),
}));

const ctx = buildToolContext({
  userId: "user-1",
  locale: "en",
  orgId: "org-1",
  countryCode: "GR",
  baseCurrency: "EUR",
  role: "owner",
});

type Schema = {
  properties: Record<
    string,
    { items?: { properties: Record<string, unknown> } }
  >;
};

async function schemaOf(name: "createDraftInvoice") {
  const { createTools } = await import("@/lib/ai/tools");
  const tools = createTools(ctx, { role: "owner" }) as unknown as Record<
    string,
    { inputSchema: { jsonSchema: unknown } }
  >;
  return (await tools[name].inputSchema.jsonSchema) as Schema;
}

describe.each(["createDraftInvoice"] as const)(
  "%s: the card shows what the tool accepts",
  (name) => {
    it("shows every top-level field, and no field the tool does not take", async () => {
      const { properties } = await schemaOf(name);
      expect(Object.keys(properties).sort()).toEqual(
        [...SHOWN_INPUT_KEYS[name]].sort(),
      );
    });

    it("shows every field of a line, and no other", async () => {
      const { properties } = await schemaOf(name);
      expect(Object.keys(properties.items.items!.properties).sort()).toEqual(
        [...SHOWN_LINE_KEYS[name]].sort(),
      );
    });

    it("does not take what has no lookup and no use here", async () => {
      const { properties } = await schemaOf(name);
      for (const key of ["internalNotes", "categoryId"])
        expect(properties).not.toHaveProperty(key);
      expect(Object.keys(properties.items.items!.properties)).not.toContain(
        "taxCategory",
      );
    });
  },
);
