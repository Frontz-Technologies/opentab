import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..", "fixtures", "mydata");
const xmlFiles = readdirSync(dir).filter((f) => f.endsWith(".xml"));

describe("myDATA fixtures are fictional", () => {
  it("has the full fixture set", () => {
    expect(xmlFiles.length).toBeGreaterThanOrEqual(15);
  });

  it.each(xmlFiles)("%s holds only fictional identifiers", (name) => {
    const xml = readFileSync(join(dir, name), "utf8");
    expect(xml).toContain("Fictional test data");

    const vatNumbers = [
      ...xml.matchAll(/<(?:\w+:)?(?:vatNumber|entityVatNumber)>([^<]*)</g),
    ].map((m) => m[1]);
    for (const vat of vatNumbers) {
      expect(vat).toMatch(/^(000000\d{3}|DE000000\d{3})$/);
    }

    const marks = [
      ...xml.matchAll(
        /<(?:\w+:)?(?:mark|invoiceMark|classificationMark|paymentMethodMark|cancellationMark|cancelledByMark|correlatedInvoices)>([^<]*)</g,
      ),
    ].map((m) => m[1]);
    for (const mark of marks) expect(mark.startsWith("999")).toBe(true);

    expect(xml).not.toContain("@");
  });
});
