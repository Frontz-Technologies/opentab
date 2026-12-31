import { describe, it, expect } from "vitest";
import {
  validateTaxTable,
  taxTableFor,
  TaxTableMissingError,
} from "@opentab/country-kit";
import {
  TAX_TABLES,
  SOURCE_HOSTS,
  vatTable,
  incomeTaxTable,
  advanceTable,
  newBusinessAdvanceTable,
  socialSecurityTable,
  employedRatesFor,
} from "../src/tax-tables";
import { calculateGreekTax, missingGreekTaxTable } from "../src/tax-calculator";

const today = new Date().toISOString().slice(0, 10);

const input = {
  annualRevenue: 30000,
  deductibleExpenses: 0,
  entityType: "freelancer" as const,
  efkaCategory: 1,
};

function incomeTaxFor(taxYear: number): number {
  const r = calculateGreekTax({ ...input, taxYear });
  if ("error" in r) throw new Error(r.error);
  return r.incomeTax;
}

describe("tax tables source", () => {
  it("every table validates", () => {
    for (const t of TAX_TABLES) {
      expect(() => validateTaxTable(t, today)).not.toThrow();
    }
  });

  it("no entry is marked reviewed in the future", () => {
    for (const t of TAX_TABLES) {
      for (const e of t.entries) expect(e.reviewedOn <= today).toBe(true);
    }
  });

  it("every entry source is https on an allowed host", () => {
    for (const t of TAX_TABLES) {
      for (const e of t.entries) {
        for (const source of e.sources) {
          const url = new URL(source.url);
          expect(url.protocol).toBe("https:");
          expect(SOURCE_HOSTS).toContain(url.host.replace(/^www\./, ""));
        }
      }
    }
  });

  it("has exactly the eight expected tables", () => {
    expect(TAX_TABLES.map((t) => t.id)).toEqual([
      "gr.vat",
      "gr.vat-exemptions",
      "gr.income_tax",
      "gr.social_security",
      "gr.corporate",
      "gr.advance",
      "gr.advance_minimum",
      "gr.new_business_advance",
    ]);
  });

  it("a year with no table gives the typed tax_table_missing result", () => {
    expect(calculateGreekTax({ ...input, taxYear: 2024 })).toEqual({
      error: "tax_table_missing",
      table: "gr.income_tax",
      year: 2024,
    });
  });

  it("golden income tax for 2025 and 2026", () => {
    // 2025: 9% of 10000 + 22% of 10000 + 28% of 10000
    expect(incomeTaxFor(2025)).toBe(5900);
    // 2026: 9% + 20% + 26%
    expect(incomeTaxFor(2026)).toBe(5500);
  });

  it("the newest entry is open-ended, so a later year keeps the 2026 scale", () => {
    const entry = taxTableFor(incomeTaxTable, 2030);
    expect(entry.fromYear).toBe(2026);
    expect(entry.toYear).toBeNull();
    expect(incomeTaxFor(2030)).toBe(5500);
  });

  it("the freelancer advance rate drops from 55% to 50% in 2027", () => {
    expect(taxTableFor(advanceTable, 2026).values.freelancerRate).toBe(0.55);
    expect(taxTableFor(advanceTable, 2027).values.freelancerRate).toBe(0.5);
  });

  it("the new-business advance is half for 3 years, or 1 for a freelancer, in every year", () => {
    for (const year of [2025, 2026, 2027, 2030]) {
      expect(taxTableFor(newBusinessAdvanceTable, year).values).toEqual({
        share: 0.5,
        companyYears: 3,
        freelancerYears: 1,
      });
    }
  });

  it("the new-business advance is one entry from 2025, sourced from the Gazette A 188 extract and the May 2026 handbook", () => {
    expect(newBusinessAdvanceTable.entries).toHaveLength(1);
    const e = taxTableFor(newBusinessAdvanceTable, 2025);
    expect([e.fromYear, e.toYear]).toEqual([2025, null]);
    const urls = e.sources.map((s) => s.url);
    const titles = e.sources.map((s) => s.title);
    // Art. 12 only changes the rate; the "first time" wording is not new.
    expect(titles.some((x) => x.includes("art. 12, p. 8905"))).toBe(true);
    expect(titles.some((x) => x.includes("art. 53 par. 6, p. 8927"))).toBe(
      true,
    );
    expect(
      urls.filter((u) => u.includes("%CE%A6%CE%95%CE%9A.pdf")),
    ).toHaveLength(2);
    expect(titles.some((x) => x.includes("May 2026, PDF p. 32"))).toBe(true);
    expect(titles.some((x) => x.includes("May 2026, PDF p. 47"))).toBe(true);
    expect(titles.some((x) => x.includes("art. 71 par. 3"))).toBe(true);
    // No source for a separate earlier rule, and no circular that only lists the article.
    expect(titles.join(" ")).not.toContain("art. 69 par. 1 as published");
    expect(urls.some((u) => u.includes("o-3055"))).toBe(false);
  });

  it("social security has a 2025-only entry from circular 2/2025", () => {
    const e2025 = taxTableFor(socialSecurityTable, 2025);
    const e2026 = taxTableFor(socialSecurityTable, 2026);
    expect([e2025.fromYear, e2025.toYear]).toEqual([2025, 2025]);
    expect([e2026.fromYear, e2026.toYear]).toEqual([2026, null]);
    expect(e2025.sources.map((x) => x.url)).toEqual([
      expect.stringContaining("2-2025"),
      expect.stringContaining("EGK_3_2025"),
    ]);
    expect(e2025.reviewedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(e2026.sources[0].title).not.toContain("2025 uses the same amounts");
    expect(e2025.values.unemploymentLevyMonthly).toBe(10);
  });

  it("2025 stores the cap but no unconfirmed employer or employee rates", () => {
    const employed = taxTableFor(socialSecurityTable, 2025).values.employed;
    expect(employed?.monthlyCap).toBe(7572.62);
    expect(employed).not.toHaveProperty("employerRate");
    expect(employed).not.toHaveProperty("employeeRate");
  });

  it("reading the 2025 employed rates gives the typed missing result", () => {
    expect(employedRatesFor(2025)).toEqual({
      error: "employed_rates_missing",
      year: 2025,
    });
  });

  it("reads the 2026 employed rates", () => {
    expect(employedRatesFor(2026)).toEqual({
      employerRate: 0.2179,
      employeeRate: 0.1387,
      monthlyCap: 7761.14,
    });
  });

  it("employed rates for a year with no entry throw the missing-table error", () => {
    expect(() => employedRatesFor(2024)).toThrow(TaxTableMissingError);
  });

  it("VAT rates for 2026", () => {
    const rates = taxTableFor(vatTable, 2026).values.rates.map((r) => r.rate);
    expect(rates).toEqual([24, 13, 6, 0]);
  });
});

describe("missingGreekTaxTable", () => {
  it("names the first table without an entry for the year", () => {
    expect(missingGreekTaxTable(2024)).toEqual({
      table: "gr.vat",
      year: 2024,
    });
  });

  it("checks every table in TAX_TABLES", () => {
    const covers = (
      e: { fromYear: number; toYear: number | null },
      y: number,
    ) => y >= e.fromYear && (e.toYear === null || y <= e.toYear);
    for (const t of TAX_TABLES) {
      const year = Math.min(...t.entries.map((e) => e.fromYear)) - 1;
      const expected = TAX_TABLES.find(
        (x) => !x.entries.some((e) => covers(e, year)),
      );
      expect(missingGreekTaxTable(year)).toEqual({
        table: expected?.id,
        year,
      });
    }
  });

  it("is null for years the tables cover", () => {
    for (const year of [2025, 2026, 2031]) {
      expect(missingGreekTaxTable(year)).toBeNull();
    }
  });
});
