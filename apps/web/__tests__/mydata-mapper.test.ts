import { describe, it, expect } from "vitest";
import { z } from "zod";
import { parseRequestedDoc } from "@opentab/country-gr/mydata";
import { toSourceRecord } from "../lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { fixture } from "../../../packages/country-gr/test/fixtures/mydata/builders";
import { invoice } from "./helpers/mydata-sync-fixtures";

// Same rules as `sourceRecordSchema` in the inbox module (#419). When that
// module is on main, replace this copy with the real schema.
const sourceRecordShape = z.object({
  source: z.enum(["mydata_received", "mydata_transmitted"]),
  externalRef: z.string().min(1).max(255),
  kind: z.string().min(1).max(50),
  counterpartyTaxId: z.string().max(50).nullish(),
  counterpartyName: z.string().max(255).nullish(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
  currency: z.string().length(3).nullish(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  documentNumber: z.string().max(100).nullish(),
  rawPayload: z.unknown().optional(),
});

const received = ["received-page-1.xml", "received-page-2.xml"];
const transmitted = ["transmitted-mixed.xml", "single-invoice-no-list.xml"];

describe("toSourceRecord", () => {
  it.each([
    ["cash for the whole total", "3", true],
    ["on credit", "5", false],
    ["no way of paying", null, null],
  ])("states paid on the spot: %s", (_, type, expected) => {
    const inv = invoice("999000000009", type ? { paymentTypes: [type] } : {});
    expect(toSourceRecord(inv, "received").paidOnSpot).toBe(expected);
  });

  it("maps a received invoice: issuer is the counterparty", () => {
    const [inv] = parseRequestedDoc(fixture("received-page-1.xml")).invoices;
    expect(toSourceRecord(inv, "received")).toMatchObject({
      source: "mydata_received",
      externalRef: "999000000001",
      kind: "invoice",
      counterpartyTaxId: "000000001",
      counterpartyName: "Δοκιμαστική Προμηθευτής ΑΕ",
      amount: "200.50",
      currency: "EUR",
      issueDate: "2025-03-14",
      documentNumber: "Α 101",
    });
  });

  it("marks 5.1 as a credit note and keeps the amount non-negative", () => {
    const [credit] = parseRequestedDoc(fixture("received-page-2.xml")).invoices;
    const record = toSourceRecord(credit, "received");
    expect(record.kind).toBe("credit_note");
    expect(record.amount).toBe("12.40");
  });

  it("maps transmitted: counterpart is the counterparty, or null for a receipt", () => {
    const [foreign, receipt, withheld] = parseRequestedDoc(
      fixture("transmitted-mixed.xml"),
    ).invoices;
    expect(toSourceRecord(foreign, "transmitted")).toMatchObject({
      source: "mydata_transmitted",
      counterpartyTaxId: "DE000000001",
      counterpartyName: "Beispiel GmbH",
    });
    expect(toSourceRecord(receipt, "transmitted")).toMatchObject({
      counterpartyTaxId: null,
      counterpartyName: null,
      kind: "invoice",
    });
    // The amount is gross + withheld (what the document cost); the breakdown stays in rawPayload.
    const w = toSourceRecord(withheld, "transmitted");
    expect(w.amount).toBe("1240.00");
    expect(w.rawPayload.invoiceSummary.totalWithheldAmount).toBe("200.00");
  });

  it("uses the document currency when present and skips empty number parts", () => {
    const [inv] = parseRequestedDoc(fixture("received-page-1.xml")).invoices;
    const noSeries = {
      ...inv,
      invoiceHeader: { ...inv.invoiceHeader, series: " ", currency: "USD" },
    };
    const record = toSourceRecord(noSeries, "received");
    expect(record.documentNumber).toBe("101");
    expect(record.currency).toBe("USD");
  });

  it.each([
    ...received.map((f) => [f, "received"] as const),
    ...transmitted.map((f) => [f, "transmitted"] as const),
  ])("every invoice of %s fits the source record rules (%s)", (name, dir) => {
    const page = parseRequestedDoc(fixture(name));
    expect(page.invoices.length).toBeGreaterThan(0);
    for (const inv of page.invoices) {
      const record = toSourceRecord(inv, dir);
      expect(sourceRecordShape.safeParse(record).success).toBe(true);
      expect(record.externalRef).toBe(inv.mark);
    }
  });
});

describe("toSourceRecord identity fields", () => {
  const base = {
    type: "1.1",
    aa: "7",
    series: "A",
    issuerVat: "123456789",
    issuerName: "Supplier SA",
    counterpartVat: "987654321",
    counterpartName: "Client SA",
    summary: { totalWithheldAmount: "0.00" },
  };

  it("received: purchase, uid as sent, bare number without series", () => {
    const inv = { ...invoice("100000001", base), uid: "ABCDEF0123" };
    expect(toSourceRecord(inv, "received")).toMatchObject({
      direction: "purchase",
      sourceUid: "ABCDEF0123",
      bareNumber: "7",
      documentNumber: "A 7",
      withheldAmount: "0.00",
    });
  });

  it.each(["13.1", "13.30", "14.1", "14.30", "16.1", "13.31", "14.31"])(
    "transmitted %s: purchase, counterparty is the issuer",
    (type) => {
      const record = toSourceRecord(
        invoice("100000001", { ...base, type }),
        "transmitted",
      );
      expect(record.direction).toBe("purchase");
      expect(record.counterpartyName).toBe("Supplier SA");
      expect(record.counterpartyTaxId).toBe("123456789");
    },
  );

  it.each(["1.1", "2.1", "5.1"])(
    "transmitted %s: sale, counterparty is the counterpart",
    (type) => {
      const record = toSourceRecord(
        invoice("100000001", { ...base, type }),
        "transmitted",
      );
      expect(record.direction).toBe("sale");
      expect(record.counterpartyName).toBe("Client SA");
      expect(record.counterpartyTaxId).toBe("987654321");
    },
  );

  it("sale to a US client: the document key keeps the country prefix", () => {
    const record = toSourceRecord(
      invoice("100000001", {
        ...base,
        counterpartCountry: "US",
        counterpartVat: "123456789",
      }),
      "transmitted",
    );
    expect(record.counterpartyTaxId).toBe("US123456789");
  });

  it("sale to a German client: the prefix as before", () => {
    const record = toSourceRecord(
      invoice("100000001", {
        ...base,
        counterpartCountry: "DE",
        counterpartVat: "987654321",
      }),
      "transmitted",
    );
    expect(record.counterpartyTaxId).toBe("DE987654321");
  });

  it("sale to a Greek client: the number as sent", () => {
    const record = toSourceRecord(
      invoice("100000001", { ...base, counterpartCountry: "GR" }),
      "transmitted",
    );
    expect(record.counterpartyTaxId).toBe("987654321");
  });

  it("purchase from a US supplier: unchanged", () => {
    const record = toSourceRecord(
      invoice("100000001", {
        ...base,
        type: "13.1",
        issuerCountry: "US",
        issuerVat: "123456789",
      }),
      "transmitted",
    );
    expect(record.direction).toBe("purchase");
    expect(record.counterpartyTaxId).toBe("123456789");
  });

  it("sale whose number cannot be read: unchanged", () => {
    const record = toSourceRecord(
      invoice("100000001", {
        ...base,
        counterpartCountry: "US",
        counterpartVat: "not-a-tax-id",
      }),
      "transmitted",
    );
    expect(record.counterpartyTaxId).toBe("not-a-tax-id (US)");
  });

  it("transmitted 11.1 without counterpart: sale with null tax id", () => {
    const record = toSourceRecord(
      invoice("100000001", { ...base, type: "11.1", counterpartVat: null }),
      "transmitted",
    );
    expect(record.direction).toBe("sale");
    expect(record.counterpartyTaxId).toBeNull();
  });

  it("sourceUid is null when the invoice has no uid", () => {
    expect(
      toSourceRecord(invoice("100000001", base), "received").sourceUid,
    ).toBeNull();
  });

  it("bareNumber drops control characters and blanks", () => {
    expect(
      toSourceRecord(invoice("100000001", { ...base, aa: "  " }), "received")
        .bareNumber,
    ).toBeNull();
    expect(
      toSourceRecord(invoice("100000001", { ...base, aa: "12\t3" }), "received")
        .bareNumber,
    ).toBe("12 3");
  });

  it("withheldAmount is the printed total", () => {
    const record = toSourceRecord(
      invoice("100000001", {
        ...base,
        summary: { totalWithheldAmount: "5.00" },
      }),
      "received",
    );
    expect(record.withheldAmount).toBe("5.00");
  });
});
