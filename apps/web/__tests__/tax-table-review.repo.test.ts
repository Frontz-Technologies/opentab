import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatReport,
  loadTables,
  reviewTaxTables,
} from "../../../scripts/tax-tables/check.mjs";

const TODAY = "2026-12-24";

const entry = (
  fromYear: number,
  toYear: number | null,
  reviewedOn: string,
) => ({
  fromYear,
  toYear,
  reviewedOn,
});

describe("reviewTaxTables", () => {
  it.each([
    {
      name: "an entry ending this year leaves next year missing",
      tables: [{ id: "de.vat", entries: [entry(2025, 2026, "2026-12-21")] }],
      expected: [{ table: "de.vat", kind: "ends", year: 2027 }],
    },
    {
      name: "a table starting after next year misses both years",
      tables: [{ id: "fr.vat", entries: [entry(2028, null, "2026-12-21")] }],
      expected: [
        { table: "fr.vat", kind: "missing", year: 2026 },
        { table: "fr.vat", kind: "missing", year: 2027 },
      ],
    },
    {
      name: "an open-ended entry from before next year is carried over",
      tables: [{ id: "nl.vat", entries: [entry(2026, null, "2026-12-21")] }],
      expected: [{ table: "nl.vat", kind: "open-ended", year: 2027 }],
    },
    {
      name: "an entry that starts next year is fine",
      tables: [
        {
          id: "es.vat",
          entries: [
            entry(2027, null, "2026-12-21"),
            entry(2025, 2026, "2026-06-01"),
          ],
        },
      ],
      expected: [],
    },
    {
      name: "an entry in use that was reviewed over 12 months ago is stale",
      tables: [{ id: "pt.vat", entries: [entry(2025, null, "2025-12-23")] }],
      expected: [
        { table: "pt.vat", kind: "open-ended", year: 2027 },
        { table: "pt.vat", kind: "unchecked", year: 2026 },
        { table: "pt.vat", kind: "stale" },
      ],
    },
    {
      name: "a review exactly 12 months ago is not stale",
      tables: [{ id: "pt.vat", entries: [entry(2025, null, "2025-12-24")] }],
      expected: [
        { table: "pt.vat", kind: "open-ended", year: 2027 },
        { table: "pt.vat", kind: "unchecked", year: 2026 },
      ],
    },
    {
      name: "an old closed entry is not checked for age",
      tables: [
        {
          id: "it.vat",
          entries: [
            entry(2020, 2025, "2020-01-01"),
            entry(2026, 2027, "2026-12-21"),
          ],
        },
      ],
      expected: [],
    },
    {
      name: "each finding carries its own table id, in input order",
      tables: [
        { id: "gr.vat", entries: [entry(2028, null, "2026-12-21")] },
        { id: "ab.vat", entries: [entry(2028, null, "2026-12-21")] },
      ],
      expected: [
        { table: "gr.vat", kind: "missing", year: 2026 },
        { table: "gr.vat", kind: "missing", year: 2027 },
        { table: "ab.vat", kind: "missing", year: 2026 },
        { table: "ab.vat", kind: "missing", year: 2027 },
      ],
    },
  ])("$name", ({ tables, expected }) => {
    expect(reviewTaxTables(tables, TODAY)).toEqual(expected);
  });

  it("flags a table whose open entry was not reviewed since the year began", () => {
    const tables = [
      { id: "gr.income_tax", entries: [entry(2026, null, "2026-12-21")] },
    ];
    expect(reviewTaxTables(tables, "2027-01-02")).toEqual([
      { table: "gr.income_tax", kind: "unchecked", year: 2027 },
    ]);
    const findings = reviewTaxTables(tables, "2026-12-31");
    expect(findings.some((f) => f.kind === "unchecked")).toBe(false);
  });

  it("does not flag an entry reviewed inside the current year", () => {
    const tables = [
      { id: "gr.income_tax", entries: [entry(2026, null, "2027-01-01")] },
    ];
    expect(reviewTaxTables(tables, "2027-01-02")).toEqual([]);
  });

  it("does not flag a table with its own entry for the current year", () => {
    const tables = [
      { id: "gr.income_tax", entries: [entry(2027, null, "2026-12-21")] },
    ];
    expect(reviewTaxTables(tables, "2027-01-02")).toEqual([]);
  });
});

it("names an open-ended table only from October on", () => {
  const tables = [{ id: "nl.vat", entries: [entry(2026, null, "2026-06-01")] }];
  expect(reviewTaxTables(tables, "2026-09-30")).toEqual([]);
  expect(reviewTaxTables(tables, "2026-10-01")).toEqual([
    { table: "nl.vat", kind: "open-ended", year: 2027 },
  ]);
});

describe("loadTables", () => {
  const packages = join(__dirname, "../../../packages");

  it("reads the tables of the country packages", () => {
    const ids = loadTables(packages).map((t: { id: string }) => t.id);
    expect(ids).toContain("gr.vat");
  });

  it("fails when it finds no table, instead of reporting that all is fine", () => {
    expect(() => loadTables(join(__dirname, "helpers"))).toThrow(
      "No tax tables found",
    );
  });
});

describe("formatReport", () => {
  it("says when no table needs review", () => {
    expect(formatReport([], TODAY)).toContain("No tax table needs review");
  });

  it("writes one line per finding", () => {
    const lines = formatReport(
      [
        { table: "de.vat", kind: "ends", year: 2027 },
        { table: "pt.vat", kind: "stale" },
      ],
      TODAY,
    )
      .split("\n")
      .filter((line: string) => line.startsWith("- "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("- de.vat: ");
    expect(lines[1]).toContain("- pt.vat: ");
  });

  it("names a table running on an entry not reviewed since the year began", () => {
    expect(
      formatReport(
        [{ table: "gr.vat", kind: "unchecked", year: 2027 }],
        "2027-01-02",
      ),
    ).toContain(
      "- gr.vat: 2027 runs on an open entry not reviewed since the year began",
    );
  });
});
