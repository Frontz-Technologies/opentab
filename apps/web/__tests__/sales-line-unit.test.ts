import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createDocumentSchema, salesLineSchema } from "@/lib/entities";
import { UNIT_CODES } from "@/lib/books/client";

describe("the assistant's unit code", () => {
  it("says what each code means and what to do when none fits", () => {
    const json = z.toJSONSchema(salesLineSchema, { io: "input" });
    const { description = "" } = json.properties?.unitCode as {
      description?: string;
    };
    for (const code of UNIT_CODES) expect(description).toContain(code);
    expect(description).toContain("write the unit in the name");
  });

  it("says the same on a line of the document tools", () => {
    const json = z.toJSONSchema(createDocumentSchema("invoice"), {
      io: "input",
      unrepresentable: "any",
    });
    expect(JSON.stringify(json)).toContain("HUR hour, DAY day");
  });
});
