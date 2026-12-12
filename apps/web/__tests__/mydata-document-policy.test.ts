import { describe, it, expect } from "vitest";
import {
  documentPolicy,
  paidByCashOrCard,
  IGNORE_REASON,
  creditInvoiceTypes,
  purchaseInvoiceTypes,
  purchaseVatRule,
} from "../lib/country/providers/gr/integrations/mydata/inbound/document-policy";
import { CREDIT_NOTE_TYPES } from "../lib/country/providers/gr/integrations/mydata/inbound/mapper";

describe("documentPolicy", () => {
  it("turns received money documents into expenses and issued ones into invoices", () => {
    for (const t of ["1.1", "1.6", "2.1", "2.4"]) {
      expect(documentPolicy(t, "received").action).toBe("expense");
      expect(documentPolicy(t, "issued").action).toBe("invoice");
      expect(documentPolicy(t, "issued").paidOnSpot).toBe(false);
    }
  });

  it("marks retail receipts paid on the spot", () => {
    const r = documentPolicy("11.1", "issued");
    expect(r).toMatchObject({
      action: "invoice",
      kind: "receipt",
      paidOnSpot: true,
    });
    expect(documentPolicy("11.3", "received")).toMatchObject({
      action: "expense",
      kind: "invoice",
      paidOnSpot: true,
    });
  });

  it("never turns a credit type into an expense or invoice, in either direction", () => {
    for (const t of ["5.1", "5.2", "11.4", "13.31", "14.31"]) {
      for (const d of ["received", "issued"] as const) {
        expect(documentPolicy(t, d)).toMatchObject({
          action: "credit",
          kind: "credit_note",
        });
      }
    }
  });

  it("leaves 14.5 and 15.1 for the user, never drafted", () => {
    const types = ["14.5", "15.1"];
    for (const t of types) {
      for (const d of ["received", "issued"] as const) {
        expect(documentPolicy(t, d)).toMatchObject({
          action: "unmatched",
          manualOnly: true,
        });
      }
    }
  });

  it("ignores 17.x, delivery documents and POS records with a reason", () => {
    for (const t of ["17.1", "17.6", "9.3", "10.1", "6.1", "12"]) {
      expect(documentPolicy(t, "received")).toMatchObject({
        action: "ignore",
        reason: IGNORE_REASON.TYPE_NOT_USED,
      });
    }
  });

  it("ignores unknown codes without throwing, including hostile keys", () => {
    for (const t of ["99.9", "", "abc", "__proto__", "constructor", "4"]) {
      expect(documentPolicy(t, "issued")).toMatchObject({
        action: "ignore",
        reason: IGNORE_REASON.UNKNOWN_TYPE,
      });
    }
  });
});

describe("paidByCashOrCard", () => {
  it("is true only when every payment is cash (3) or POS (7)", () => {
    expect(paidByCashOrCard(["3"])).toBe(true);
    expect(paidByCashOrCard(["3", "7"])).toBe(true);
    expect(paidByCashOrCard(["3", "5"])).toBe(false);
    expect(paidByCashOrCard([])).toBe(false);
  });
});

describe("group 8 and credit types", () => {
  it("agrees with the mapper on which types give money back", () => {
    expect([...CREDIT_NOTE_TYPES].sort()).toEqual(creditInvoiceTypes().sort());
    for (const t of CREDIT_NOTE_TYPES) {
      for (const d of ["received", "issued"] as const) {
        expect(documentPolicy(t, d)).toMatchObject({
          action: "credit",
          kind: "credit_note",
        });
      }
    }
  });

  it("never turns 8.4, 8.5, 8.1 or 8.2 into an expense or an invoice", () => {
    for (const d of ["received", "issued"] as const) {
      expect(documentPolicy("8.4", d)).toMatchObject({
        action: "ignore",
        reason: IGNORE_REASON.POS_PAYMENT_RECORD,
      });
      expect(documentPolicy("8.5", d).action).toBe("credit");
      for (const t of ["8.1", "8.2"]) {
        expect(documentPolicy(t, d)).toMatchObject({
          action: "unmatched",
          manualOnly: true,
        });
      }
    }
  });

  it("gives no known type a plain money action by default", () => {
    for (const t of ["8.6", "9.3", "17.1", "99.9", ""]) {
      for (const d of ["received", "issued"] as const) {
        expect(["expense", "invoice"]).not.toContain(
          documentPolicy(t, d).action,
        );
      }
    }
  });
});

describe("purchase types", () => {
  it("lists the types the business records as buyer, 14.5 and 15.1 left out", () => {
    expect(purchaseInvoiceTypes().sort()).toEqual(
      [
        "13.1",
        "13.2",
        "13.3",
        "13.4",
        "13.30",
        "13.31",
        "14.1",
        "14.2",
        "14.3",
        "14.4",
        "14.30",
        "14.31",
        "16.1",
      ].sort(),
    );
  });

  it("a transmitted purchase is an expense; received, it stays unmatched; credit types stay credit", () => {
    for (const t of purchaseInvoiceTypes()) {
      const credit = ["13.31", "14.31"].includes(t);
      for (const d of ["received", "issued"] as const) {
        expect(documentPolicy(t, d)).toMatchObject(
          credit
            ? { action: "credit", kind: "credit_note" }
            : d === "issued"
              ? { action: "expense", manualOnly: false }
              : { action: "unmatched", manualOnly: true },
        );
      }
    }
  });

  it("gives each purchase type its VAT rule and no other type one", () => {
    const rule = (t: string) => purchaseVatRule(t);
    for (const t of ["14.1", "14.2", "14.3", "14.4", "14.31"]) {
      expect(rule(t)).toBe("reverse_charge");
    }
    for (const t of [
      "13.1",
      "13.2",
      "13.3",
      "13.4",
      "13.30",
      "13.31",
      "14.30",
    ]) {
      expect(rule(t)).toBe("issuer_country");
    }
    expect(rule("16.1")).toBe("as_received");
    for (const t of ["1.1", "2.1", "5.1", "11.1", "14.5", "15.1", "nope"]) {
      expect(rule(t)).toBeNull();
    }
  });
});
