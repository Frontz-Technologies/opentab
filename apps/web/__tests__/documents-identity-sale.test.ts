import { describe, expect, it } from "vitest";
import { identityOfSale } from "@/lib/documents/identity-sale";

const record = {
  number: "A 0040",
  contactVatNumber: "EL987654321",
  contactName: "Fictional Client",
  issueDate: "2026-03-10",
  currencyCode: "eur",
  total: "124.00",
  taxAmount: "24.00",
  cancelled: false,
};

describe("identityOfSale", () => {
  it("maps a sale invoice to a sale identity with no source ids", () => {
    expect(identityOfSale("invoice", record, "GR")).toEqual({
      direction: "sale",
      docType: "invoice",
      partyTaxId: "987654321",
      partyName: "Fictional Client",
      number: "A40",
      numberText: "A 0040",
      bareNumber: "A40",
      issueDate: "2026-03-10",
      currency: "EUR",
      amount: "124.00",
      bookedVat: "24.00",
      cancelled: false,
    });
  });

  it("strips the own-country prefix and keeps a foreign one", () => {
    expect(identityOfSale("invoice", record, "GR").partyTaxId).toBe(
      "987654321",
    );
    expect(
      identityOfSale("invoice", { ...record, contactVatNumber: "DE123" }, "GR")
        .partyTaxId,
    ).toBe("DE123");
  });

  it("drops leading zeros of the number", () => {
    expect(
      identityOfSale("credit_note", { ...record, number: "CN-0007/0002" }, "GR")
        .number,
    ).toBe("CN72");
  });

  it("is unsigned and has two decimals", () => {
    const id = identityOfSale(
      "credit_note",
      { ...record, total: "-50", taxAmount: "-9.6" },
      "GR",
    );
    expect(id).toMatchObject({
      docType: "credit_note",
      amount: "50.00",
      bookedVat: "9.60",
    });
  });

  it("uses an empty tax ID, name and number when none is stored", () => {
    expect(
      identityOfSale(
        "invoice",
        { ...record, number: null, contactVatNumber: null, contactName: null },
        "GR",
      ),
    ).toMatchObject({ partyTaxId: "", partyName: "", number: "" });
  });

  it("carries the cancelled flag", () => {
    expect(
      identityOfSale("invoice", { ...record, cancelled: true }, "GR").cancelled,
    ).toBe(true);
  });
});

describe("the number as written", () => {
  it("is kept beside the matching form by identityFromFields", async () => {
    const { identityFromFields } = await import("@/lib/documents/identity");
    expect(
      identityFromFields({ direction: "purchase", number: "inv-012" }),
    ).toMatchObject({ number: expect.any(String), numberText: "inv-012" });
  });
});
