import path from "node:path";
import { describe, expect, it } from "vitest";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import {
  OLD_COLUMNS,
  PENDING_CONVERSION,
  readersWithoutDocumentId,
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

  it("reads the real sources of the app", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.path === "lib/documents/reconcile.ts")).toBe(
      true,
    );
    expect(files.every((f) => !f.path.includes("__tests__"))).toBe(true);
  });
});

describe("a kind enters DOCUMENT_READ_KINDS only when its readers are converted", () => {
  it.each(DOCUMENT_READ_KINDS.map((k) => [k]))(
    "%s: no reader of its old column is left",
    (kind) => {
      for (const [name, c] of Object.entries(OLD_COLUMNS)) {
        if (!c.kinds.includes(kind)) continue;
        expect(
          { column: name, files: readersWithoutDocumentId(files, c.pattern) },
          `files that read ${name} without document_id`,
        ).toEqual({ column: name, files: [] });
      }
      expect(PENDING_CONVERSION[kind] ?? []).toEqual([]);
    },
  );

  it("the list of duties names every kind of the gate", () => {
    expect(Object.keys(PENDING_CONVERSION).sort()).toEqual(
      ["bill", "credit_note", "invoice", "supplier_credit"].sort(),
    );
  });
});
