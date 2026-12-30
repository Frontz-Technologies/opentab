import { describe, expect, it } from "vitest";
import { saleState, toSaleRow } from "@/lib/invoicing/sale-row";

const S = "2026-12-01T10:00:00.000Z";

describe("saleState", () => {
  it.each<[string, string | null, string | null, string]>([
    ["draft", null, null, "draft"],
    ["issued", null, "unpaid", "published"],
    ["issued", S, "unpaid", "sent"],
    ["issued", S, "partly_paid", "sent"],
    ["issued", S, "credited", "sent"],
    ["issued", null, "nothing_due", "published"],
    ["issued", S, "nothing_due", "sent"],
    ["issued", null, "paid", "paid"],
    ["issued", S, "paid", "paid"],
    ["void", S, null, "cancelled"],
    ["void", null, null, "cancelled"],
  ])("%s / %s / %s -> %s", (status, sentAt, paymentState, expected) => {
    expect(saleState({ status, sentAt, paymentState })).toBe(expected);
  });

  it("throws on an unknown status", () => {
    expect(() =>
      saleState({ status: "booked", sentAt: null, paymentState: null }),
    ).toThrow("unknown sale status: booked");
  });

  it.each(["sent", "accepted", "rejected", "converted"])(
    "keeps the quote status %s",
    (status) => {
      expect(saleState({ status, sentAt: null, paymentState: null })).toBe(
        status,
      );
    },
  );
});

describe("toSaleRow", () => {
  const base = {
    id: "sale-1",
    status: "issued",
    issuer: "internal",
    number: "INV-2026-0001",
    counterpartyName: "Acme GmbH",
    contactName: "Jane Roe",
    issueDate: "2026-12-01",
    dueDate: "2026-12-15",
    validUntil: null,
    currencyCode: "EUR",
    exchangeRate: "1.000000",
    totals: { taxInclusiveTotal: "1190.00" },
    openBalance: "1190.00",
    paymentState: "unpaid",
    sentAt: S,
  };

  it("maps a full summary", () => {
    expect(toSaleRow(base)).toEqual({
      id: "sale-1",
      number: "INV-2026-0001",
      name: "Acme GmbH",
      issueDate: "2026-12-01",
      dueDate: "2026-12-15",
      validUntil: null,
      total: "1190.00",
      openBalance: "1190.00",
      currencyCode: "EUR",
      exchangeRate: "1.000000",
      state: "sent",
      external: false,
    });
  });

  it("falls back to contactName, then to an empty name", () => {
    expect(toSaleRow({ ...base, counterpartyName: null }).name).toBe(
      "Jane Roe",
    );
    expect(
      toSaleRow({ ...base, counterpartyName: null, contactName: null }).name,
    ).toBe("");
  });

  it("defaults a null openBalance to 0.00", () => {
    expect(toSaleRow({ ...base, openBalance: null }).openBalance).toBe("0.00");
  });

  it("marks an external void document as cancelled", () => {
    const row = toSaleRow({ ...base, issuer: "external", status: "void" });
    expect(row.external).toBe(true);
    expect(row.state).toBe("cancelled");
  });
});
