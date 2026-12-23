import { describe, it, expect } from "vitest";
import {
  taxTableFor,
  TaxTableMissingError,
  sourcesOf,
  validateTaxTable,
  type TaxTable,
  type TaxTableEntry,
} from "../src/tax-table";

type Values = { rate: number };
type Entry = { fromYear: number } & Partial<TaxTableEntry<Values>>;

function table(entries: Entry[]): TaxTable<Values> {
  return {
    id: "gr.income_tax",
    entries: entries.map((e) => ({
      fromYear: e.fromYear,
      toYear: e.toYear ?? null,
      values: e.values ?? { rate: 1 },
      source: e.source ?? { url: "https://example.gov/a", title: "Law" },
      reviewedOn: e.reviewedOn ?? "2026-01-10",
    })),
  };
}

const TODAY = "2026-06-01";

describe("taxTableFor", () => {
  const t = table([
    { fromYear: 2025, toYear: 2025 },
    { fromYear: 2026, toYear: null },
  ]);

  it("returns the entry covering a closed year", () => {
    expect(taxTableFor(t, 2025).fromYear).toBe(2025);
  });

  it("returns the open-ended entry for later years", () => {
    expect(taxTableFor(t, 2026).toYear).toBeNull();
    expect(taxTableFor(t, 2030).fromYear).toBe(2026);
  });

  it("throws a typed error for a year before the first entry", () => {
    const run = () => taxTableFor(t, 2024);
    expect(run).toThrow(TaxTableMissingError);
    expect(run).toThrow("No gr.income_tax tax table for 2024");
    try {
      run();
    } catch (e) {
      expect((e as TaxTableMissingError).table).toBe("gr.income_tax");
      expect((e as TaxTableMissingError).year).toBe(2024);
    }
  });
});

describe("validateTaxTable", () => {
  it("accepts a valid table", () => {
    const t = table([
      { fromYear: 2025, toYear: 2025 },
      { fromYear: 2026, toYear: null },
    ]);
    expect(() => validateTaxTable(t, TODAY)).not.toThrow();
  });

  it.each([
    ["an http source", { source: { url: "http://example.gov/a", title: "x" } }],
    ["a missing source url", { source: { title: "x" } }],
    ["a missing reviewedOn", { reviewedOn: undefined }],
    ["an impossible date", { reviewedOn: "2025-13-01" }],
    ["a future review date", { reviewedOn: "2026-07-01" }],
    ["toYear before fromYear", { fromYear: 2025, toYear: 2024 }],
  ])("rejects %s", (_name, patch) => {
    const t = table([{ fromYear: 2025, toYear: 2025 }]);
    Object.assign(t.entries[0], patch);
    expect(() => validateTaxTable(t, TODAY)).toThrow();
  });

  it("rejects overlapping ranges", () => {
    const t = table([
      { fromYear: 2025, toYear: 2026 },
      { fromYear: 2026, toYear: null },
    ]);
    expect(() => validateTaxTable(t, TODAY)).toThrow();
  });

  it("rejects two open-ended entries", () => {
    const t = table([
      { fromYear: 2025, toYear: null },
      { fromYear: 2026, toYear: null },
    ]);
    expect(() => validateTaxTable(t, TODAY)).toThrow();
  });

  it("rejects a table with no entries", () => {
    expect(() => validateTaxTable(table([]), TODAY)).toThrow();
  });
});

describe("validateTaxTable without today", () => {
  const future = table([{ fromYear: 2025, reviewedOn: "2999-01-01" }]);

  it("skips the future-date rule", () => {
    expect(() => validateTaxTable(future)).not.toThrow();
  });

  it("applies it when today is given", () => {
    expect(() => validateTaxTable(future, TODAY)).toThrow();
  });
});

describe("validateTaxTable history", () => {
  const previous = table([{ fromYear: 2025, toYear: 2026 }]);

  it("rejects new values for a year up to the current one", () => {
    const next = table([
      { fromYear: 2025, toYear: 2025, values: { rate: 2 } },
      { fromYear: 2026, toYear: null },
    ]);
    expect(() => validateTaxTable(next, TODAY, previous)).toThrow();
  });

  it("allows a new reviewedOn, a closed toYear and a new entry", () => {
    const next = table([
      { fromYear: 2025, toYear: 2025, reviewedOn: "2026-05-01" },
      { fromYear: 2026, toYear: 2026 },
      { fromYear: 2027, toYear: null },
    ]);
    expect(() => validateTaxTable(next, TODAY, previous)).not.toThrow();
  });

  it("rejects a dropped entry", () => {
    const next = table([{ fromYear: 2026, toYear: null }]);
    expect(() => validateTaxTable(next, TODAY, previous)).toThrow();
  });

  it("rejects splitting a covered span with a changed rate", () => {
    const prev = table([
      { fromYear: 2024, toYear: 2026, values: { rate: 55 } },
    ]);
    const next = table([
      { fromYear: 2024, toYear: 2024, values: { rate: 55 } },
      { fromYear: 2025, toYear: null, values: { rate: 50 } },
    ]);
    expect(() => validateTaxTable(next, TODAY, prev)).toThrow();
  });

  it("rejects shortening a span without a replacement", () => {
    const prev = table([{ fromYear: 2024, toYear: 2026 }]);
    const next = table([{ fromYear: 2024, toYear: 2025 }]);
    expect(() => validateTaxTable(next, TODAY, prev)).toThrow();
  });

  it("allows a split with the same values and source", () => {
    const prev = table([{ fromYear: 2024, toYear: 2026 }]);
    const next = table([
      { fromYear: 2024, toYear: 2025 },
      { fromYear: 2026, toYear: null },
    ]);
    expect(() => validateTaxTable(next, TODAY, prev)).not.toThrow();
  });

  it("lets a future entry change", () => {
    const prev = table([{ fromYear: 2027, toYear: null }]);
    const next = table([
      { fromYear: 2026, toYear: 2026 },
      { fromYear: 2027, toYear: null, values: { rate: 9 } },
    ]);
    expect(() => validateTaxTable(next, TODAY, prev)).not.toThrow();
  });
});

describe("several sources per entry", () => {
  const a = { url: "https://example.gov/a", title: "Law A" };
  const b = { url: "https://example.gov/b", title: "Law B" };

  it("accepts an array of two sources", () => {
    const t = table([{ fromYear: 2025, toYear: 2025, source: [a, b] }]);
    expect(() => validateTaxTable(t, TODAY)).not.toThrow();
  });

  it("rejects an empty source array", () => {
    const t = table([{ fromYear: 2025, toYear: 2025, source: [] }]);
    expect(() => validateTaxTable(t, TODAY)).toThrow();
  });

  it("rejects an http url inside a source array", () => {
    const bad = { url: "http://example.gov/b", title: "Law B" };
    const t = table([{ fromYear: 2025, toYear: 2025, source: [a, bad] }]);
    expect(() => validateTaxTable(t, TODAY)).toThrow();
  });

  it("sourcesOf returns a single source as an array and arrays as-is", () => {
    const single = table([{ fromYear: 2025, toYear: 2025, source: a }]);
    expect(sourcesOf(single.entries[0])).toEqual([a]);
    const multi = table([{ fromYear: 2025, toYear: 2025, source: [a, b] }]);
    expect(sourcesOf(multi.entries[0])).toEqual([a, b]);
  });

  it("a changed source array of a started entry is rejected", () => {
    const previous = table([{ fromYear: 2025, toYear: 2025, source: [a, b] }]);
    const c = { url: "https://example.gov/c", title: "Law B" };
    const next = table([{ fromYear: 2025, toYear: 2025, source: [a, c] }]);
    expect(() => validateTaxTable(next, TODAY, previous)).toThrow(
      /must not change/,
    );
  });
});
