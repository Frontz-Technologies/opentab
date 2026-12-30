import path from "node:path";
import { describe, expect, it } from "vitest";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import {
  OLD_COLUMN_IS_RIGHT,
  OLD_COLUMNS,
  PENDING_CONVERSION,
  readersWithoutDocumentId,
  SHARED_DUTIES,
  UNCONVERTED_READERS,
  sourceFiles,
} from "./helpers/matched-column-scan";

const files = sourceFiles(path.resolve(__dirname, ".."));

describe("the scan of old id columns", () => {
  const column = OLD_COLUMNS.matched_expense_id.pattern;

  it("names a file that reads the column and never document_id", () => {
    const found = readersWithoutDocumentId(
      [
        { path: "a.ts", text: "row.matchedExpenseId" },
        { path: "b.ts", text: "row.matchedExpenseId ?? row.documentId" },
        { path: "c.ts", text: "unrelated" },
        {
          path: "d.ts",
          text: "select matched_expense_id from inbound_document",
        },
      ],
      column,
    );
    expect(found).toEqual(["a.ts", "d.ts"]);
  });

  it("a mention of documentId far from the column does not count as converted", () => {
    const far = `row.matchedExpenseId\n${"\n".repeat(30)}flag.documentId`;
    expect(
      readersWithoutDocumentId([{ path: "far.ts", text: far }], column),
    ).toEqual(["far.ts"]);
    const near = `const id = row.matchedExpenseId ?? row.documentId;`;
    expect(
      readersWithoutDocumentId([{ path: "near.ts", text: near }], column),
    ).toEqual([]);
  });

  it.each(Object.entries(OLD_COLUMNS))(
    "%s is read by at least one real file, so a rename turns this red",
    (_name, c) => {
      expect(
        files.filter((f) => c.pattern.test(f.text)).length,
      ).toBeGreaterThan(0);
    },
  );

  it.each(Object.entries(OLD_COLUMNS))(
    "%s: the list of unconverted readers is exact",
    (name, c) => {
      expect(
        readersWithoutDocumentId(files, c.pattern),
        "a new reader, or an entry in UNCONVERTED_READERS or OLD_COLUMN_IS_RIGHT that is converted now",
      ).toEqual(
        [
          ...UNCONVERTED_READERS[name],
          ...Object.keys(OLD_COLUMN_IS_RIGHT[name] ?? {}),
        ].sort(),
      );
    },
  );

  it("no file is in both lists", () => {
    for (const name of Object.keys(OLD_COLUMNS)) {
      const unconverted = UNCONVERTED_READERS[name];
      for (const file of Object.keys(OLD_COLUMN_IS_RIGHT[name] ?? {})) {
        expect(unconverted).not.toContain(file);
      }
    }
  });

  it("reads the real sources of the app", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.path === "lib/documents/reconcile.ts")).toBe(
      true,
    );
    expect(files.every((f) => !f.path.includes("__tests__"))).toBe(true);
  });
});

describe("a kind enters DOCUMENT_READ_KINDS only when its readers are converted", () => {
  it("a kind with no old column or no list of duties is refused", () => {
    const covered = (kind: string) =>
      Object.values(OLD_COLUMNS).some((c) => c.kinds.some((k) => k === kind)) &&
      kind in PENDING_CONVERSION;
    expect(covered("bill")).toBe(true);
    expect(covered("debit_note")).toBe(false);
    expect(DOCUMENT_READ_KINDS.filter((k) => !covered(k))).toEqual([]);
  });

  it.each(DOCUMENT_READ_KINDS.map((k) => [k]))(
    "%s: no reader of its old column is left",
    (kind) => {
      for (const [name, c] of Object.entries(OLD_COLUMNS)) {
        if (!c.kinds.includes(kind)) continue;
        expect(
          { column: name, files: UNCONVERTED_READERS[name] },
          `files that read ${name} without document_id`,
        ).toEqual({ column: name, files: [] });
      }
      expect(PENDING_CONVERSION[kind] ?? []).toEqual([]);
      expect(SHARED_DUTIES).toEqual([]);
    },
  );

  it("the list of duties names every kind of the gate", () => {
    expect(Object.keys(PENDING_CONVERSION).sort()).toEqual(
      ["bill", "credit_note", "invoice", "supplier_credit"].sort(),
    );
  });
});
