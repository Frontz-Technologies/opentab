import { describe, expect, it } from "vitest";
import {
  billFromRecord,
  type BillRecord,
} from "@/lib/documents/bill-from-record";

const record = (over: Partial<BillRecord> = {}): BillRecord => ({
  source: "mailbox",
  kind: "invoice",
  amount: "124.00",
  documentNumber: "A-7",
  counterpartyName: "Acme",
  counterpartyTaxId: "123456789",
  counterpartyCountry: null,
  ...over,
});

const facts = {
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  exchangeRate: null,
  contactId: null,
};

describe("billFromRecord", () => {
  it("books the whole amount at no VAT, as stated", () => {
    const bill = billFromRecord("org", record(), facts);
    expect(bill).toMatchObject({
      kind: "bill",
      origin: "mailbox",
      number: "A-7",
      counterpartyName: "Acme",
      content: {
        mode: "recorded",
        lines: [{ netAmount: "124.00", taxes: [{ amount: "0.00" }] }],
      },
    });
    expect(bill).not.toHaveProperty("integration");
  });

  it("makes a positive supplier credit of a credit note", () => {
    const bill = billFromRecord(
      "org",
      record({ source: "mydata_received", kind: "credit_note" }),
      facts,
    );
    expect(bill).toMatchObject({
      kind: "supplier_credit",
      origin: "integration",
      integration: "mydata",
    });
  });

  it("names a supplier without a name by its tax ID", () => {
    const bill = billFromRecord(
      "org",
      record({ counterpartyName: null }),
      facts,
    );
    expect(bill.counterpartyName).toBe("123456789");
  });

  it("names no supplier when the record says nothing about one", () => {
    const bill = billFromRecord(
      "org",
      record({ counterpartyName: null, counterpartyTaxId: null }),
      facts,
    );
    expect(bill.counterpartyName).toBeNull();
  });

  it.each(["", "  "])(
    "reads a blank number or name %j as none, which the table accepts",
    (blank) => {
      const bill = billFromRecord(
        "org",
        record({ documentNumber: blank, counterpartyName: blank }),
        facts,
      );
      expect(bill).toMatchObject({
        number: null,
        counterpartyName: "123456789",
      });
    },
  );
});
