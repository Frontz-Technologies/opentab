import { describe, it, expect } from "vitest";
import { matchSent } from "../lib/country/providers/gr/integrations/mydata/inbound/find-sent";
import type { RequestedDocPage } from "@opentab/country-gr/mydata";

const expected = {
  series: "INV",
  aa: "INV-0007",
  issueDate: "2025-03-14",
  invoiceType: "2.1",
  issuerVatNumber: "000000001",
  total: "124.00",
};

const other = {
  series: "X",
  aa: "X-1",
  issueDate: "2025-01-01",
  invoiceType: "2.1",
};

function page(invoices: unknown[], over: Record<string, unknown> = {}) {
  return {
    continuation: null,
    invoices,
    cancelledInvoices: [],
    incomeClassifications: [],
    expensesClassifications: [],
    paymentMethods: [],
    rejected: [],
    ...over,
  } as unknown as RequestedDocPage;
}

function inv(mark: string, over: Record<string, unknown> = {}) {
  return {
    mark,
    qrCodeUrl: undefined,
    issuer: { vatNumber: "000000001", country: "GR" },
    invoiceHeader: {
      series: "INV",
      aa: "INV-0007",
      issueDate: "2025-03-14",
      invoiceType: "2.1",
    },
    invoiceSummary: { totalGrossValue: "124.00" },
    ...over,
  };
}

const more = { nextPartitionKey: "a", nextRowKey: "b" };

describe("matchSent", () => {
  it("finds the MARK and QR link of a matching record", () => {
    const p = page([inv("123", { qrCodeUrl: "https://qr.example/1" })]);
    expect(matchSent([p], expected)).toEqual({
      state: "found",
      externalId: "123",
      qrUrl: "https://qr.example/1",
    });
  });

  it("is not_found when every page was read and nothing matches", () => {
    const p = page([inv("999", { invoiceHeader: other })]);
    expect(matchSent([p], expected)).toEqual({ state: "not_found" });
  });

  it("is unknown without any page", () => {
    expect(matchSent([], expected)).toEqual({ state: "unknown" });
  });

  it("finds a match on a later page", () => {
    const p1 = page([], { continuation: more });
    const p2 = page([inv("555")]);
    expect(matchSent([p1, p2], expected)).toMatchObject({
      state: "found",
      externalId: "555",
    });
  });

  it("is unknown when a record was unreadable and nothing matches", () => {
    const p = page([inv("999", { invoiceHeader: other })], {
      rejected: [{ list: "invoices" }],
    });
    expect(matchSent([p], expected)).toEqual({ state: "unknown" });
  });

  it("is unknown when pages remain", () => {
    const p = page([inv("999", { invoiceHeader: other })], {
      continuation: more,
    });
    expect(matchSent([p], expected)).toEqual({ state: "unknown" });
  });

  it("is unknown for the same number with another document type", () => {
    const header = { ...expected, invoiceType: "1.1" };
    const p = page([inv("123", { invoiceHeader: header })]);
    // Asking again never changes the answer: a person has to look.
    expect(matchSent([p], expected)).toEqual({ state: "unknown", stuck: true });
  });

  it("is unknown and stuck for the same number with another total", () => {
    const p = page([
      inv("123", { invoiceSummary: { totalGrossValue: "125.00" } }),
    ]);
    expect(matchSent([p], expected)).toEqual({ state: "unknown", stuck: true });
    // The same amount written another way is the same total.
    const same = page([
      inv("123", { invoiceSummary: { totalGrossValue: "124" } }),
    ]);
    expect(matchSent([same], expected)).toMatchObject({ state: "found" });
  });

  it("is not stuck by another total while pages remain: the document may be on them", () => {
    const p = page(
      [inv("123", { invoiceSummary: { totalGrossValue: "1.00" } })],
      {
        continuation: more,
      },
    );
    expect(matchSent([p], expected)).toEqual({ state: "unknown" });
  });

  it("is not stuck by another type while pages remain: the document may be on them", () => {
    const header = { ...expected, invoiceType: "1.1" };
    const p = page([inv("123", { invoiceHeader: header })], {
      continuation: more,
    });
    expect(matchSent([p], expected)).toEqual({ state: "unknown" });
  });

  it("is stuck when ten pages were read and more remain, not when fewer were", () => {
    const full = () => page([inv("999", { invoiceHeader: other })]);
    const ten = [
      ...Array.from({ length: 9 }, () =>
        page([inv("999", { invoiceHeader: other })], { continuation: more }),
      ),
      page([inv("999", { invoiceHeader: other })], { continuation: more }),
    ];
    expect(matchSent(ten, expected)).toEqual({ state: "unknown", stuck: true });
    expect(matchSent(ten.slice(0, 9), expected)).toEqual({ state: "unknown" });
    expect(matchSent([...ten.slice(0, 9), full()], expected)).toEqual({
      state: "not_found",
    });
  });

  it("ignores a record of another issuer", () => {
    const p = page([inv("123", { issuer: { vatNumber: "000000002" } })]);
    expect(matchSent([p], expected)).toEqual({ state: "not_found" });
  });

  it("takes the smaller MARK as a number, not as text", () => {
    const p = page([inv("400000000010"), inv("99999999999")]);
    expect(matchSent([p], expected)).toMatchObject({
      externalId: "99999999999",
    });
  });

  it("still finds a match next to an unreadable record", () => {
    const p = page([inv("123")], { rejected: [{ list: "invoices" }] });
    expect(matchSent([p], expected)).toMatchObject({ state: "found" });
  });

  it("ignores an unreadable record of another list", () => {
    const p = page([inv("999", { invoiceHeader: other })], {
      rejected: [{ list: "paymentMethods" }],
    });
    expect(matchSent([p], expected)).toEqual({ state: "not_found" });
  });

  it("finds a record that carries no issuer", () => {
    const p = page([inv("123", { issuer: undefined })]);
    expect(matchSent([p], expected)).toMatchObject({ state: "found" });
  });

  it("does not find a record that is cancelled at the source", () => {
    const p = page([inv("123", { cancelledByMark: "456" })]);
    expect(matchSent([p], expected)).toEqual({ state: "unknown", stuck: true });
  });

  it("asks again when a cancelled record is on an unfinished listing", () => {
    const p = page([inv("123", { cancelledByMark: "456" })], {
      continuation: more,
    });
    expect(matchSent([p], expected)).toEqual({ state: "unknown" });
  });

  it("prefers a live record over a cancelled one", () => {
    const p = page([inv("100", { cancelledByMark: "456" }), inv("200")]);
    expect(matchSent([p], expected)).toMatchObject({
      state: "found",
      externalId: "200",
    });
  });
});
