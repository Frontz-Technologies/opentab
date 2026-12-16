import { describe, expect, it } from "vitest";
import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  identityFromFields,
  identityOfExpense,
  identityOfRow,
} from "@/lib/documents/identity";

const row = (o: Partial<InboundDocument> = {}) =>
  ({
    id: "r1",
    orgId: "o1",
    countryCode: "GR",
    kind: "invoice",
    source: "mydata_received",
    direction: "purchase",
    externalRef: "400001",
    sourceUid: "UID1",
    bareNumber: "12",
    documentNumber: "TPY 12",
    documentNumberNormalized: "TPY12",
    counterpartyTaxId: "123456789",
    counterpartyName: "Fictional Supplies",
    amount: "124.00",
    withheldAmount: null,
    bookedVat: "24.00",
    reviewReason: null,
    currency: "eur",
    issueDate: "2026-03-10",
    ...o,
  }) as InboundDocument;

describe("identityOfRow", () => {
  it("maps the stored columns", () => {
    expect(identityOfRow(row())).toMatchObject({
      direction: "purchase",
      docType: "invoice",
      partyTaxId: "123456789",
      partyName: "Fictional Supplies",
      number: "TPY12",
      bareNumber: "12",
      currency: "EUR",
      amount: "124.00",
      bookedVat: "24.00",
      sourceUid: "UID1",
      sourceMark: "400001",
      rowId: "r1",
    });
  });

  it("maps a credit note", () => {
    expect(identityOfRow(row({ kind: "credit_note" })).docType).toBe(
      "credit_note",
    );
  });

  it("has no comparable amount for a record that needs a person", () => {
    const id = identityOfRow(row({ reviewReason: "extra_charges" }));
    expect(id.amount).toBeNull();
    expect(id.reviewReason).toBe("extra_charges");
    expect(identityOfRow(row({ amount: null })).amount).toBeNull();
  });

  it("computes the amount after withholding", () => {
    const after = (withheldAmount: string | null) =>
      identityOfRow(row({ withheldAmount })).amountAfterWithholding;
    expect(after("20.00")).toBe("104.00");
    expect(after("0.00")).toBeNull();
    expect(after(null)).toBeNull();
    expect(after("200.00")).toBeNull();
  });

  it("has no source mark for a mailbox record and keeps a null VAT", () => {
    expect(
      identityOfRow(row({ source: INBOUND_DOCUMENT_SOURCE.MAILBOX }))
        .sourceMark,
    ).toBeNull();
    expect(identityOfRow(row({ bookedVat: null })).bookedVat).toBeNull();
  });

  it("falls back to the normalised bare number", () => {
    expect(
      identityOfRow(row({ documentNumberNormalized: null, bareNumber: "0012" }))
        .number,
    ).toBe("12");
  });

  it("reads only stored columns, never the raw payload", () => {
    const withPayload = {
      ...row(),
      rawPayloadJson: { invoiceSummary: { totalWithheldAmount: "50.00" } },
    } as InboundDocument;
    expect(identityOfRow(withPayload).amountAfterWithholding).toBeNull();
  });
});

describe("identityOfExpense", () => {
  const e = {
    contactName: "Fictional Supplies",
    contactVatNumber: "EL 123456789",
    supplierInvoiceNumber: "TPY 0012",
    expenseDate: "2026-03-10",
    currencyCode: "EUR",
    total: "-124.00",
    taxAmount: "-24.00",
  };

  it("reads a negative total as a credit note, unsigned", () => {
    expect(identityOfExpense(e, "GR")).toMatchObject({
      partyTaxId: "123456789",
      number: "TPY12",
      bareNumber: "TPY12",
      docType: "credit_note",
      amount: "124.00",
      bookedVat: "24.00",
    });
  });

  it("reads a positive total as an invoice", () => {
    expect(identityOfExpense({ ...e, total: "124.00" }, "GR").docType).toBe(
      "invoice",
    );
  });

  it("gives empty text for missing contact fields", () => {
    const id = identityOfExpense(
      {
        ...e,
        contactName: null,
        contactVatNumber: null,
        supplierInvoiceNumber: null,
      },
      "GR",
    );
    expect([id.partyName, id.partyTaxId, id.number]).toEqual(["", "", ""]);
  });
});

describe("identityFromFields", () => {
  it("normalises loose fields", () => {
    expect(
      identityFromFields(
        {
          direction: "purchase",
          partyTaxId: "EL 123456789",
          number: "tpy 0012",
          currency: "eur",
          amount: "-12.5",
          issueDate: "2026-03-10",
        },
        "GR",
      ),
    ).toMatchObject({
      partyTaxId: "123456789",
      number: "TPY12",
      bareNumber: "TPY12",
      currency: "EUR",
      amount: "12.50",
      bookedVat: null,
      docType: "invoice",
    });
  });

  it("gives empty values for only a direction", () => {
    expect(identityFromFields({ direction: "purchase" })).toMatchObject({
      number: "",
      partyTaxId: "",
      amount: null,
      currency: null,
      issueDate: null,
    });
  });
});
