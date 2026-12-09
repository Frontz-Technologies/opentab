// What each myDATA document type becomes. Types are from the spec's invoice
// type table (section 8.1, v2.0.2). An unknown code never throws: it is
// stored as ignored. Credit types are 5.1, 5.2, 8.5, 11.4, 13.31 and 14.31.

export type PolicyDirection = "received" | "issued";

export type PolicyAction =
  | "expense" // received money document: becomes an expense
  | "invoice" // issued income document: becomes an external invoice
  | "credit" // stored and left for the user, never an expense or invoice
  | "unmatched" // stored for the user to create or ignore, never drafted
  | "ignore";

export type PolicyKind = "invoice" | "receipt" | "credit_note";

export const IGNORE_REASON = {
  TYPE_NOT_USED: "type_not_used",
  UNKNOWN_TYPE: "unknown_type",
  EVENT_NOT_USED: "event_not_used",
  /** Records a card payment of a sale that has its own document. */
  POS_PAYMENT_RECORD: "pos_payment_record",
  ISSUED_HERE: "issued_here",
  /** Already cancelled when first seen: the supplier normally reissues it. */
  CANCELLED_IN_SOURCE: "cancelled_in_source",
} as const;

export interface PolicyResult {
  action: PolicyAction;
  kind: PolicyKind;
  reason?: string;
  /** Retail receipts and cash sales are paid on the spot. */
  paidOnSpot: boolean;
  /**
   * Never drafted automatically and left alone by the repair step: the user
   * creates or ignores the row (types the user records for purchases the
   * supplier does not transmit, and types whose meaning needs a person).
   */
  manualOnly: boolean;
}

interface Row {
  kind: PolicyKind;
  /** What the type is, before direction. */
  group: "money" | "retail" | "credit" | "manual" | "pos_payment" | "unused";
}

const ROWS: Record<string, Row> = {};
const set = (codes: string[], row: Row) => {
  for (const c of codes) ROWS[c] = row;
};

// 1.x sales invoices, 2.x service invoices.
set(["1.1", "1.2", "1.3", "1.4", "1.5", "1.6"], {
  kind: "invoice",
  group: "money",
});
set(["2.1", "2.2", "2.3", "2.4"], { kind: "invoice", group: "money" });
// 11.x retail: 11.1 retail sales receipt, 11.2 service receipt, 11.3
// simplified invoice, 11.5 retail receipt on behalf of third parties.
set(["11.1", "11.2", "11.5"], { kind: "receipt", group: "retail" });
set(["11.3"], { kind: "invoice", group: "retail" });
// 8.5 is the POS refund receipt: it gives money back, so it goes the credit
// way (stored for the user, never an expense or an invoice).
set(["5.1", "5.2", "8.5", "11.4", "13.31", "14.31"], {
  kind: "credit_note",
  group: "credit",
});
// 8.4 is the POS payment receipt. It records the card payment of a sale that
// is reported by its own document, so drafting it would count the same money
// twice. It is ignored, with its own reason.
set(["8.4"], { kind: "receipt", group: "pos_payment" });
// Recorded by the receiver (13.x, 14.x, 15.1, 16.1). The spec does not say
// which party is the supplier in these types, so they are never drafted.
set(["13.1", "13.2", "13.3", "13.4", "13.30"], {
  kind: "receipt",
  group: "manual",
});
set(["14.1", "14.2", "14.3", "14.4", "14.5", "14.30", "15.1", "16.1"], {
  kind: "invoice",
  group: "manual",
});
// Acquisition titles (3.x), contract income (7.1), rents income (8.1) and the
// accommodation tax collection receipt (8.2), all in the type table of the
// v2.0.2 spec: money may be involved but the right treatment needs a person.
// Never drafted.
set(["3.1", "3.2", "7.1", "8.1", "8.2"], { kind: "invoice", group: "manual" });
// Self-delivery, POS collection records, purchase orders, delivery and
// dispatch documents, type 12, accounting entries 17.x.
set(
  [
    "6.1",
    "6.2",
    "8.6",
    "9.1",
    "9.2",
    "9.3",
    "10.1",
    "10.2",
    "12",
    "17.1",
    "17.2",
    "17.3",
    "17.4",
    "17.5",
    "17.6",
  ],
  { kind: "invoice", group: "unused" },
);

/** The invoice types that give money back, for tests against the mapper. */
export function creditInvoiceTypes(): string[] {
  return Object.keys(ROWS).filter((t) => ROWS[t]!.group === "credit");
}

/**
 * The credit types an issued document of which becomes a credit note: 5.1, 5.2
 * and 11.4. 8.5 (POS refund receipt) would subtract the sale twice, and 13.31
 * and 14.31 are transmitted by the buyer, so they stay stored for the user.
 */
export function buildableCreditTypes(): string[] {
  return ["5.1", "5.2", "11.4"];
}

/** The invoice types a received document of which becomes an expense. */
export function expenseInvoiceTypes(): string[] {
  return Object.keys(ROWS).filter(
    (t) => ROWS[t]!.group === "money" || ROWS[t]!.group === "retail",
  );
}

const base = { paidOnSpot: false, manualOnly: false };

export function documentPolicy(
  invoiceType: string,
  direction: PolicyDirection,
): PolicyResult {
  const row = Object.hasOwn(ROWS, invoiceType) ? ROWS[invoiceType] : undefined;
  if (!row) {
    return {
      ...base,
      action: "ignore",
      kind: "invoice",
      reason: IGNORE_REASON.UNKNOWN_TYPE,
    };
  }
  switch (row.group) {
    case "unused":
      return {
        ...base,
        action: "ignore",
        kind: row.kind,
        reason: IGNORE_REASON.TYPE_NOT_USED,
      };
    case "pos_payment":
      return {
        ...base,
        action: "ignore",
        kind: row.kind,
        reason: IGNORE_REASON.POS_PAYMENT_RECORD,
      };
    case "credit":
      return { ...base, action: "credit", kind: row.kind };
    case "manual":
      return { ...base, action: "unmatched", kind: row.kind, manualOnly: true };
    case "retail":
      return {
        ...base,
        action: direction === "received" ? "expense" : "invoice",
        kind: row.kind,
        paidOnSpot: true,
      };
    default:
      return {
        ...base,
        action: direction === "received" ? "expense" : "invoice",
        kind: row.kind,
      };
  }
}

/** Payment method codes (spec 8.12): 3 cash, 7 POS / e-POS. */
const PAID_ON_SPOT_PAYMENT_TYPES = new Set(["3", "7"]);

/** True when every payment detail is cash or card, and there is at least one. */
export function paidByCashOrCard(paymentTypes: readonly string[]): boolean {
  return (
    paymentTypes.length > 0 &&
    paymentTypes.every((t) => PAID_ON_SPOT_PAYMENT_TYPES.has(t))
  );
}
