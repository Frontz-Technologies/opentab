import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The read side lives in the package; the sync loop and builders in core.
const dirs = [
  join(
    __dirname,
    "..",
    "..",
    "..",
    "packages",
    "country-gr",
    "src",
    "mydata",
    "inbound",
  ),
  join(
    __dirname,
    "..",
    "lib",
    "country",
    "providers",
    "gr",
    "integrations",
    "mydata",
    "inbound",
  ),
];
const where = new Map<string, string>();
for (const dir of dirs) {
  for (const f of readdirSync(dir)) {
    if (f.endsWith(".ts")) where.set(f, dir);
  }
}
const files = [...where.keys()];

/** Source with comments removed, so a doc comment cannot trip or hide a check. */
function code(name: string): string {
  return readFileSync(join(where.get(name)!, name), "utf8")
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

  // A synced cancellation voids the document the sync made earlier, with its payments.
  const ALLOWED: Record<string, RegExp[]> = {
    "cancel-sale-document.ts": [/\bapplyTransition\b/, /\bvoidPayment\b/],
  };
  const BANNED = [
    /\ballocateNumber\b/,
    /\bapplyTransition\b/,
    /\bsubmitDocument\b/,
    /\bcancelDocument\b/,
    /(submit|cancel)-document/,
    /invoicing\/email/,
    /\(app\)\/(invoices|credit-notes)\//,
    /sale-(actions|form-actions|credit)\b/,
    /\b(issue|send|void|delete|restore)(Invoice|CreditNote)\b/,
    /\bvoidPayment\b/,
    /\b(recordInvoicePayment|resolveSend(Invoice|CreditNote)|cancelCopyInvoice)\b/,
    /\bcreate(SaleDraft|CreditDraft|AndPublishSale|AndPublishCredit)\b/,
  ];

  it.each(files)(
    "%s never reaches numbering, submission, email or sale actions",
    (name) => {
      const src = code(name);
      const allowed = (ALLOWED[name] ?? []).map(String);
      for (const banned of BANNED) {
        if (!allowed.includes(String(banned))) expect(src).not.toMatch(banned);
      }
    },
  );

  it("allows only what is still used", () => {
    for (const [name, patterns] of Object.entries(ALLOWED)) {
      for (const pattern of patterns) expect(code(name)).toMatch(pattern);
    }
  });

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
