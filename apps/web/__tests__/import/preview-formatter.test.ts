import { describe, it, expect } from "vitest";
import { formatCard } from "@/lib/import/preview-formatter";

describe("formatCard", () => {
  it("formats invoices with number · contact then total · issue date", () => {
    expect(
      formatCard(
        "invoices",
        {
          invoiceNumber: "INV-2026-001",
          contactName: "Acme Corp",
          total: "1200.50",
          currencyCode: "EUR",
          issueDate: "2026-04-27",
        },
        "us",
      ),
    ).toEqual({
      primary: "INV-2026-001 · Acme Corp",
      secondary: ["1,200.50 EUR", "2026-04-27"],
    });
  });

  it("formats contacts with company · country · email", () => {
    expect(
      formatCard(
        "contacts",
        {
          company: "Acme Corp",
          countryCode: "GR",
          email: "billing@acme.example",
        },
        "us",
      ),
    ).toEqual({
      primary: "Acme Corp",
      secondary: ["GR", "billing@acme.example"],
    });
  });

  it("falls back to firstName lastName when company is missing", () => {
    expect(
      formatCard(
        "contacts",
        {
          firstName: "John",
          lastName: "Frontzos",
          countryCode: "GR",
        },
        "us",
      ),
    ).toEqual({
      primary: "John Frontzos",
      secondary: ["GR"],
    });
  });

  it("formats expenses with supplier · total · expenseDate", () => {
    expect(
      formatCard(
        "expenses",
        {
          supplierName: "Hetzner",
          total: "120.00",
          currencyCode: "EUR",
          expenseDate: "2026-04-15",
        },
        "us",
      ),
    ).toEqual({
      primary: "Hetzner",
      secondary: ["120.00 EUR", "2026-04-15"],
    });
  });

  it("formats credit-notes with number · contact · total · issue date", () => {
    expect(
      formatCard(
        "credit-notes",
        {
          creditNoteNumber: "CN-2026-001",
          contactName: "Acme Corp",
          total: "300.00",
          currencyCode: "EUR",
          issueDate: "2026-04-20",
        },
        "us",
      ),
    ).toEqual({
      primary: "CN-2026-001 · Acme Corp",
      secondary: ["300.00 EUR", "2026-04-20"],
    });
  });

  it("falls back to first 3 mapped values for unknown entity", () => {
    expect(
      formatCard(
        "nonexistent" as never,
        {
          a: "x",
          b: "y",
          c: "z",
          d: "w",
        },
        "us",
      ),
    ).toEqual({
      primary: "x",
      secondary: ["y", "z"],
    });
  });

  it("omits empty / undefined values from secondary", () => {
    expect(
      formatCard(
        "invoices",
        {
          invoiceNumber: "INV-1",
          contactName: "",
          total: "",
          issueDate: "",
        },
        "us",
      ),
    ).toEqual({
      primary: "INV-1",
      secondary: [],
    });
  });

  it("formats numeric strings with thousand separators when amount field", () => {
    expect(
      formatCard(
        "invoices",
        {
          invoiceNumber: "X",
          total: "1234567.89",
          currencyCode: "EUR",
        },
        "us",
      ).secondary,
    ).toContain("1,234,567.89 EUR");
  });

  it("returns (empty row) when contacts has neither company nor name parts", () => {
    expect(
      formatCard(
        "contacts",
        {
          countryCode: "GR",
        },
        "us",
      ),
    ).toEqual({
      primary: "(empty row)",
      secondary: ["GR"],
    });
  });
});

describe("formatCard amounts in the user's number format", () => {
  const row = { supplierName: "Hetzner", expenseDate: "2026-04-27" };

  it("shows 1234,5 as 1.234,50 in eu format", () => {
    expect(
      formatCard("expenses", { ...row, total: "1234,5" }, "eu").secondary[0],
    ).toBe("1.234,50");
  });

  it("shows 1.234,56 as 1,234.56 in us format", () => {
    expect(
      formatCard("expenses", { ...row, total: "1.234,56" }, "us").secondary[0],
    ).toBe("1,234.56");
  });

  it("shows text that is not an amount as typed", () => {
    expect(
      formatCard("expenses", { ...row, total: "12a" }, "us").secondary[0],
    ).toBe("12a");
  });
});
