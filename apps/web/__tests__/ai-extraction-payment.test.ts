import { describe, expect, it } from "vitest";
import { asSchema } from "ai";
import {
  buildExtractionSchema,
  normalizeExtractedData,
} from "@/lib/expenses/ai-extraction";

type Json = {
  type?: unknown;
  anyOf?: unknown;
  properties: Record<string, Json>;
};

const schema = () =>
  asSchema(buildExtractionSchema(["gr_rent"])).jsonSchema as Json & {
    required: string[];
  };

describe("the reader's payment fields", () => {
  it("are plain required texts: they add no union to the schema", () => {
    const js = schema();
    for (const key of ["paymentProof", "paymentDemand"]) {
      expect(js.required).toContain(key);
      expect(js.properties[key]).toEqual({ type: "string" });
    }
    const items = (js.properties.lineItems as unknown as { items: Json }).items;
    const unions = [
      ...Object.values(js.properties),
      ...Object.values(items.properties),
    ].filter((p) => Array.isArray(p.type) || p.anyOf);
    // The limit of structured output is 16.
    expect(unions).toHaveLength(15);
  });

  it("keeps an empty demand apart from one that is missing", () => {
    expect(
      normalizeExtractedData({ paymentProof: "PAID", paymentDemand: "" }),
    ).toMatchObject({ paymentProof: "PAID", paymentDemand: "" });
    expect(normalizeExtractedData({})).toMatchObject({
      paymentProof: "",
      paymentDemand: null,
    });
    expect(
      normalizeExtractedData({ paymentDemand: null }).paymentDemand,
    ).toBeNull();
  });
});
