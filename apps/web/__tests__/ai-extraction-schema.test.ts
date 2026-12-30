import { describe, it, expect } from "vitest";
import { asSchema } from "ai";
import { z } from "zod";
import {
  buildExtractionSchema,
  normalizeExtractedData,
} from "../lib/expenses/ai-extraction";

// The AI SDK converts Zod schemas via z.toJSONSchema(); unsupported features
// like .transform() throw before any request.
const toJsonSchema = (s: unknown): unknown =>
  (z as unknown as { toJSONSchema: (s: unknown) => unknown }).toJSONSchema(s);

const full = (overrides: Record<string, unknown> = {}) => ({
  vendorName: null,
  vendorVat: null,
  date: null,
  totalAmount: null,
  netAmount: null,
  vatAmount: null,
  currency: null,
  description: null,
  categoryCode: null,
  documentNumber: null,
  documentType: null,
  lineItems: [],
  paymentStatus: "not_stated",
  paymentProof: "",
  paymentDemand: "",
  ...overrides,
});

describe("buildExtractionSchema", () => {
  it("does not throw when building with no categories", () => {
    expect(() => buildExtractionSchema([])).not.toThrow();
  });

  it("does not throw when building with a non-empty category list", () => {
    expect(() => buildExtractionSchema(["gr_rent", "gr_other"])).not.toThrow();
  });

  it("converts cleanly via zod v4 toJSONSchema (empty categories)", () => {
    expect(() => toJsonSchema(buildExtractionSchema([]))).not.toThrow();
  });

  it("converts cleanly via zod v4 toJSONSchema (with categories)", () => {
    expect(() =>
      toJsonSchema(buildExtractionSchema(["gr_rent", "gr_other", "gr_travel"])),
    ).not.toThrow();
  });

  it("accepts a minimal valid payload", () => {
    const schema = buildExtractionSchema(["gr_rent"]);
    expect(schema.safeParse(full()).success).toBe(true);
  });

  it("rejects a payload missing a required field", () => {
    const schema = buildExtractionSchema(["gr_rent"]);
    const payload = full() as Record<string, unknown>;
    delete payload.vendorName;
    expect(schema.safeParse(payload).success).toBe(false);
  });

  it("rejects a number: only normalizeExtractedData accepts those", () => {
    const schema = buildExtractionSchema(["gr_rent"]);
    expect(schema.safeParse(full({ totalAmount: 123.45 })).success).toBe(false);
  });

  it("accepts a categoryCode in the list or null, rejects others", () => {
    const schema = buildExtractionSchema(["gr_rent", "gr_other"]);
    expect(schema.safeParse(full({ categoryCode: "gr_rent" })).success).toBe(
      true,
    );
    expect(schema.safeParse(full({ categoryCode: null })).success).toBe(true);
    expect(schema.safeParse(full({ categoryCode: "gr_unknown" })).success).toBe(
      false,
    );
  });

  it("forces categoryCode to null when no categories are provided", () => {
    const schema = buildExtractionSchema([]);
    expect(schema.safeParse(full({ categoryCode: "x" })).success).toBe(false);
    expect(schema.safeParse(full({ categoryCode: null })).success).toBe(true);
  });

  it("accepts a known documentType and rejects an unknown one", () => {
    const schema = buildExtractionSchema(["gr_rent"]);
    expect(schema.safeParse(full({ documentType: "invoice" })).success).toBe(
      true,
    );
    expect(schema.safeParse(full({ documentType: "bill" })).success).toBe(
      false,
    );
  });

  // Claude 5.5 and earlier refuse "Schema is too complex" past 24 optional
  // or 16 union-typed parameters; the plain shape has none optional and only
  // "or null" unions (#912).
  it.each([[[]], [["gr_rent", "gr_other"]]])(
    "sends a JSON schema with no optional field and only null unions (%j)",
    (codes) => {
      const js = asSchema(buildExtractionSchema(codes)).jsonSchema as {
        properties: Record<string, any>;
        required: string[];
      };
      const items = js.properties.lineItems.items as typeof js;
      for (const obj of [js, items]) {
        expect(obj.required.sort()).toEqual(Object.keys(obj.properties).sort());
      }
      const kinds = JSON.stringify(js);
      expect(kinds).not.toContain('"number"');
      expect(kinds).not.toContain("oneOf");
      const unions = [
        ...Object.values(js.properties),
        ...Object.values(items.properties),
      ].filter((p) => Array.isArray(p.type) || p.anyOf);
      expect(unions.length).toBeLessThanOrEqual(16);
      for (const u of unions) {
        const members = (u.anyOf ?? u.type).map((m: any) => m.type ?? m);
        expect(members).toContain("null");
        expect(members).toHaveLength(2);
      }
    },
  );
});

describe("normalizeExtractedData", () => {
  it("accepts numbers and junk from a text fallback without throwing", () => {
    const out = normalizeExtractedData({
      totalAmount: 12.5,
      vendorName: { a: 1 },
      lineItems: [{ name: 3, quantity: 2, unitPrice: 4.25, taxRate: 24 }, null],
    });
    expect(out.totalAmount).toBe("12.5");
    expect(out.vendorName).toBeNull();
    expect(out.lineItems[0]).toEqual({
      name: "3",
      quantity: "2",
      unitPrice: "4.25",
      taxRate: "24",
    });
    expect(normalizeExtractedData("not an object").lineItems).toEqual([]);
  });

  it("nulls a categoryCode outside the given list", () => {
    expect(
      normalizeExtractedData({ categoryCode: "x" }, ["a"]).categoryCode,
    ).toBeNull();
    expect(
      normalizeExtractedData({ categoryCode: "a" }, ["a"]).categoryCode,
    ).toBe("a");
  });

  it("coerces numeric values to strings and keeps nulls", () => {
    const out = normalizeExtractedData({
      vendorName: "Acme",
      totalAmount: 99.5,
      vendorVat: null,
    });
    expect(out.vendorName).toBe("Acme");
    expect(out.totalAmount).toBe("99.5");
    expect(out.vendorVat).toBe(null);
    expect(out.lineItems).toEqual([]);
  });

  it("preserves explicit zero VAT and distinguishes an unknown VAT rate", () => {
    const out = normalizeExtractedData({
      lineItems: [
        { name: "Coffee", quantity: 2, unitPrice: 3.5, taxRate: null },
        { name: "Software", quantity: 1, unitPrice: 20, taxRate: 0 },
        { name: "Service", quantity: 1, unitPrice: 10 },
      ],
    });
    expect(out.lineItems).toEqual([
      { name: "Coffee", quantity: "2", unitPrice: "3.5", taxRate: null },
      { name: "Software", quantity: "1", unitPrice: "20", taxRate: "0" },
      { name: "Service", quantity: "1", unitPrice: "10", taxRate: null },
    ]);
  });

  it("produces all-nulls and empty list for an empty input", () => {
    const out = normalizeExtractedData({});
    expect(out).toEqual({
      vendorName: null,
      vendorVat: null,
      date: null,
      totalAmount: null,
      netAmount: null,
      vatAmount: null,
      currency: null,
      description: null,
      categoryCode: null,
      documentNumber: null,
      documentType: null,
      lineItems: [],
      paymentStatus: "not_stated",
      paymentProof: "",
      paymentDemand: null,
    });
  });

  it("reads the printed net and VAT as text, from strings or numbers", () => {
    const out = normalizeExtractedData({ netAmount: "6.86", vatAmount: 1.34 });
    expect(out.netAmount).toBe("6.86");
    expect(out.vatAmount).toBe("1.34");
  });

  it("requires net and VAT in the strict schema, as text", () => {
    const schema = buildExtractionSchema([]);
    expect(schema.safeParse(full({ netAmount: "6.86" })).success).toBe(true);
    expect(schema.safeParse(full({ vatAmount: 1.34 })).success).toBe(false);
    const payload = full() as Record<string, unknown>;
    delete payload.netAmount;
    expect(schema.safeParse(payload).success).toBe(false);
  });

  it("passes categoryCode through unchanged", () => {
    expect(
      normalizeExtractedData({ categoryCode: "gr_rent" }).categoryCode,
    ).toBe("gr_rent");
    expect(normalizeExtractedData({ categoryCode: null }).categoryCode).toBe(
      null,
    );
  });
});
