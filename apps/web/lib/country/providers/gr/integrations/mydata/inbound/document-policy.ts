// Maps myDATA document types to policy actions. Types come from the spec's
// invoice type table (section 8.1, v2.0.2). Unknown codes are stored as ignored,
// never thrown.

import { toCents, ZERO } from "./money-cents";

export type PolicyDirection = "received" | "issued";

type PolicyAction =
  | "expense" // received money document: becomes an expense
  | "invoice" // issued income document: becomes an external invoice
  | "credit" // 5.1, 5.2 and 11.4 are built; the other credit types are left for the user
  | "unmatched" // stored for the user to create or ignore, never drafted
  | "ignore";

type PolicyKind = "invoice" | "receipt" | "credit_note";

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
   * Never drafted or repaired automatically; the user creates or ignores it.
   */
  manualOnly: boolean;
}

interface Row {
  kind: PolicyKind;
  /** What the type is, before direction. */
  group:
    | "money"
    | "retail"
    | "credit"
    | "purchase"
    | "manual"
    | "pos_payment"
    | "unused";
  /** How VAT is booked on a record the business made as buyer. */
  vat?: PurchaseVatRule;
}

/** reverse_charge: no VAT booked; issuer_country: input VAT only from a GR issuer; as_received: as sent. */
export type PurchaseVatRule =
  "reverse_charge" | "issuer_country" | "as_received";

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
set(["5.1", "5.2", "8.5", "11.4"], {
  kind: "credit_note",
  group: "credit",
});
// The buyer's credit notes: credit types too, and purchase records.
set(["13.31"], {
  kind: "credit_note",
  group: "credit",
  vat: "issuer_country",
});
set(["14.31"], { kind: "credit_note", group: "credit", vat: "reverse_charge" });
// 8.4 is the POS payment receipt; the sale is reported by its own document.
// Drafting it would count the same money twice.
set(["8.4"], { kind: "receipt", group: "pos_payment" });
// Buyer-side records (13.x, 14.1-14.4, 14.30, 16.1): issuer is the supplier. A
// transmitted one becomes an expense, built like a received document.
set(["13.1", "13.2", "13.3", "13.4", "13.30"], {
  kind: "receipt",
  group: "purchase",
  vat: "issuer_country",
});
set(["14.1", "14.2", "14.3", "14.4"], {
  kind: "invoice",
  group: "purchase",
  vat: "reverse_charge",
});
set(["14.30"], { kind: "invoice", group: "purchase", vat: "issuer_country" });
set(["16.1"], { kind: "invoice", group: "purchase", vat: "as_received" });
// 14.5 (insurance funds) and 15.1 need a person: the tax set-aside already
// adds the insurance contribution, so expensing 14.5 would count it twice.
set(["14.5", "15.1"], { kind: "invoice", group: "manual" });
// Acquisition titles (3.x), contract income (7.1), rents income (8.1) and the
// accommodation tax receipt (8.2): money may be involved but the treatment
// needs a person.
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

/** The invoice types the business records as buyer, credit types included. */
export function purchaseInvoiceTypes(): string[] {
  return Object.keys(ROWS).filter(
    (t) => ROWS[t]!.group === "purchase" || ROWS[t]!.vat,
  );
}

/** The buyer's credit types, built as a negative expense (transmitted only). */
export function purchaseCreditTypes(): string[] {
  return ["13.31", "14.31"];
}

/** The VAT rule of a purchase type, or null for any other type. */
export function purchaseVatRule(invoiceType: string): PurchaseVatRule | null {
  return (Object.hasOwn(ROWS, invoiceType) && ROWS[invoiceType]!.vat) || null;
}

/** Credit types built: issued as a credit note, received as a negative expense. 8.5 would subtract the sale twice; the buyer transmits 13.31 and 14.31. */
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
    case "purchase":
      // Only a transmitted record is a purchase of the business.
      return direction === "issued"
        ? { ...base, action: "expense", kind: row.kind }
        : { ...base, action: "unmatched", kind: row.kind, manualOnly: true };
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

/** The cents of an amount as a record writes it; null for anything else. */
function centsOf(amount: unknown): bigint | null {
  if (typeof amount !== "string" || !/^\d+(\.\d{1,2})?$/.test(amount.trim())) {
    return null;
  }
  return toCents(amount.trim());
}

/** The fields of a stored record that say how it was paid. */
interface StatedPayment {
  paymentMethods?: unknown;
  invoiceSummary?: {
    totalGrossValue?: unknown;
    totalWithheldAmount?: unknown;
  };
}

/**
 * Whether a stored record says its money changed hands on the spot: every way
 * of paying it names is cash or card, and their amounts add up to what is owed,
 * with or without what is withheld. Never in part. Null when it names no way
 * of paying, which says nothing.
 */
export function recordPaidOnSpot(payload: unknown): boolean | null {
  const record = (payload ?? {}) as StatedPayment;
  const methods = record.paymentMethods;
  if (!Array.isArray(methods) || methods.length === 0) return null;
  const stated = methods as ({ type?: unknown; amount?: unknown } | null)[];
  if (!paidByCashOrCard(stated.map((m) => String(m?.type)))) return false;
  const owed = centsOf(record.invoiceSummary?.totalGrossValue);
  if (owed === null) return false;
  let paid = ZERO;
  for (const method of stated) {
    const amount = centsOf(method?.amount);
    if (amount === null) return false;
    paid += amount;
  }
  const withheld = centsOf(record.invoiceSummary?.totalWithheldAmount) ?? ZERO;
  return paid === owed || paid === owed + withheld;
}
