import { describe, it, expect, vi } from "vitest";

// 1 USD = 0.92 EUR; any other currency has no rate. Never a live call.
vi.mock("@/lib/fx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/fx")>()),
  getFxRateWithFallback: vi.fn(async (_d: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    if (from === "IDR") return { rate: 0.00005234 };
    throw new Error("no rate");
  }),
}));

import { resolveRates } from "@/lib/import";

const ok = (rowNumber: number, currencyCode?: string) => ({
  kind: "ok" as const,
  rowNumber,
  idempotencyKey: "k",
  data: { issueDate: "2026-04-25", currencyCode } as Record<string, unknown>,
});

describe("resolveRates", () => {
  it("gives a foreign row the mocked rate", async () => {
    const [r] = await resolveRates("EUR", [ok(2, "USD")], [{}], "issueDate");
    expect(r).toMatchObject({
      kind: "ok",
      data: { currencyCode: "USD", __exchangeRate: "0.92000000" },
    });
  });

  it("keeps every digit of a small rate", async () => {
    const [r] = await resolveRates("EUR", [ok(2, "IDR")], [{}], "issueDate");
    expect(r).toMatchObject({ data: { __exchangeRate: "0.00005234" } });
  });

  it("gives an empty currency the organisation's, rate 1", async () => {
    const [r] = await resolveRates("EUR", [ok(2, "")], [{}], "issueDate");
    expect(r).toMatchObject({
      data: { currencyCode: "EUR", __exchangeRate: "1.000000" },
    });
  });

  it("blocks only the row with no rate, keeping the file values", async () => {
    const out = await resolveRates(
      "EUR",
      [ok(2, "EUR"), ok(3, "XYZ")],
      [{ c: "a" }, { c: "b" }],
      "issueDate",
    );
    expect(out[0].kind).toBe("ok");
    expect(out[1]).toMatchObject({
      kind: "blocked",
      raw: { c: "b" },
      messages: [
        {
          key: "errorNoRate",
          values: { currency: "XYZ", base: "EUR", date: "2026-04-25" },
        },
      ],
    });
  });

  it("gives a CHF company's import row without a currency the CHF", async () => {
    const [r] = await resolveRates("CHF", [ok(2)], [{}], "issueDate");
    expect(r).toMatchObject({
      data: {
        currencyCode: "CHF",
        __exchangeRate: "1.000000",
        __rateBase: "CHF",
      },
    });
  });

  it("gives every row the organisation's currency as its rate base", async () => {
    const out = await resolveRates(
      "EUR",
      [ok(2, "USD"), ok(3)],
      [{ c: "a" }, { c: "b" }],
      "issueDate",
    );
    expect(out).toMatchObject([
      { kind: "ok", data: { currencyCode: "USD", __rateBase: "EUR" } },
      { kind: "ok", data: { currencyCode: "EUR", __rateBase: "EUR" } },
    ]);
  });
});
