import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const SCAN_DIRS = ["lib", "app", "components", "hooks"];

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
}

const files: string[] = [];
for (const dir of SCAN_DIRS) walk(path.join(WEB_ROOT, dir), files);
const outside = files
  .map((f) => path.relative(WEB_ROOT, f).split(path.sep).join("/"))
  .filter((f) => !f.startsWith("lib/books/"));

const WRITES_LINES =
  /\.(insert|update|delete)\(\s*(documentLines|documentLineTaxes)\b/;
const SETS_TOTALS =
  /\.update\(\s*documents\s*\)[\s\S]{0,400}?\b(paidTotal|lineNetTotal|taxExclusiveTotal|vatTotal|taxInclusiveTotal|withholdingTotal|otherTaxTotal|payableTotal)\b/;

describe("only lib/books writes lines, line taxes and totals", () => {
  it("scans the app", () => {
    expect(outside.length).toBeGreaterThan(100);
  });

  it("finds no write to document_line or document_line_tax outside lib/books", () => {
    const hits = outside.filter((f) =>
      WRITES_LINES.test(fs.readFileSync(path.join(WEB_ROOT, f), "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it("finds no set of a total column on document outside lib/books", () => {
    const hits = outside.filter((f) =>
      SETS_TOTALS.test(fs.readFileSync(path.join(WEB_ROOT, f), "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it("the patterns catch a write", () => {
    expect(WRITES_LINES.test("await db.insert(documentLines).values(x)")).toBe(
      true,
    );
    expect(
      SETS_TOTALS.test("db.update(documents).set({ vatTotal: '1.00' })"),
    ).toBe(true);
  });
});
