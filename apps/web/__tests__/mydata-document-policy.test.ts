import { describe, it, expect } from "vitest";
import {
  documentPolicy,
  paidByCashOrCard,
  IGNORE_REASON,
} from "../lib/country/providers/gr/integrations/mydata/inbound/document-policy";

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

  it("leaves 13.x, 14.x, 15.1 and 16.1 for the user, never drafted", () => {
    const types = [
      "13.1",
      "13.2",
      "13.3",
      "13.4",
      "13.30",
      "14.1",
      "14.2",
      "14.3",
      "14.4",
      "14.5",
      "14.30",
      "15.1",
      "16.1",
    ];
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
    for (const t of ["17.1", "17.6", "9.3", "10.1", "8.4", "6.1", "12"]) {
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
