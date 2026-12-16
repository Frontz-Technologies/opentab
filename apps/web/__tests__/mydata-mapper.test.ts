import { describe, it, expect } from "vitest";
import { z } from "zod";
import { parseRequestedDoc } from "../lib/country/providers/gr/integrations/mydata/inbound/parser";
import { toSourceRecord } from "../lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { fixture } from "./fixtures/mydata/builders";

// Same rules as `sourceRecordSchema` in the documents module (#419). When that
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
