import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(
  __dirname,
  "..",
  "lib",
  "country",
  "providers",
  "gr",
  "integrations",
  "mydata",
  "inbound",
);
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));

/** Source with comments removed, so a doc comment cannot trip or hide a check. */
function code(name: string): string {
  return readFileSync(join(dir, name), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("inbound/ is read-only", () => {
  it("has source files to check", () => {
    expect(files).toContain("request-docs.ts");
  });

  it.each(files)("%s does not submit, cancel or build outbound XML", (name) => {
    const src = code(name);
    for (const banned of [
      /\bPOST\b/,
      /SendInvoices/,
      /CancelInvoice/,
      /buildInvoicesDoc/,
      /xml-builder/,
    ]) {
      expect(src).not.toMatch(banned);
    }
  });

  it.each(files)(
    "%s never reaches numbering, submission, email or invoice actions",
    (name) => {
      const src = code(name);
      for (const banned of [
        /assign-document-number/,
        /assignDocumentNumber/,
        /submit-invoice/,
        /submitInvoiceToPlugins/,
        /cancelInvoiceOnPlugins/,
        /invoicing\/email/,
        /\(app\)\/invoices\/actions/,
        /nextNumber/,
      ]) {
        expect(src).not.toMatch(banned);
      }
    },
  );

  it.each(files)("%s does not turn amounts into floats", (name) => {
    const src = code(name);
    expect(src).not.toMatch(/parseFloat\(/);
    expect(src).not.toMatch(/\.toFixed\(/);
  });

  it.each([
    "mapper.ts",
    "schema-invoice.ts",
    "schema-events.ts",
    "tree-to-object.ts",
    "xml-tree.ts",
  ])("%s never uses Number()", (name) => {
    expect(code(name)).not.toMatch(/\bNumber\(/);
  });

  it("only issues GET to the two read operations", () => {
    const src = code("request-docs.ts");
    expect(src).toContain('method: "GET"');
    const query = code("request-query.ts");
    expect(query).toContain('"RequestDocs" | "RequestTransmittedDocs"');
    expect(query).not.toMatch(/Request(MyIncome|MyExpenses|VatInfo|E3Info)/);
  });
});
