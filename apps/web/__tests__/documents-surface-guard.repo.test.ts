import path from "node:path";
import { describe, expect, it } from "vitest";
import { DOCUMENT_SURFACES } from "@/lib/capabilities/areas/documents/surfaces";
import {
  OLD_COLUMNS,
  OLD_PATH_READERS,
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
        "a new reader, or a listed one that reads the column no more",
      ).toEqual(
        [...UNCONVERTED_READERS[name], ...OLD_PATH_READERS[name]].sort(),
      );
    },
  );

  it("reads the real sources of the app", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.path === "lib/documents/reconcile.ts")).toBe(
      true,
    );
    expect(files.every((f) => !f.path.includes("__tests__"))).toBe(true);
  });
});

describe("a purchase kind is offered only when its readers are converted", () => {
  it.each(Object.values(OLD_COLUMNS).flatMap((c) => c.kinds))(
    "%s has no surface while a duty is open",
    (kind) => {
      const open = [
        ...SHARED_DUTIES,
        ...(PENDING_CONVERSION[kind] ?? []),
        ...Object.entries(OLD_COLUMNS)
          .filter(([, c]) => c.kinds.includes(kind))
          .flatMap(([name]) => UNCONVERTED_READERS[name]),
      ];
      if (open.length > 0) expect(DOCUMENT_SURFACES[kind]).toBeUndefined();
    },
  );
});
