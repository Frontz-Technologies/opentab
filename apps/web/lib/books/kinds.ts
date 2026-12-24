export const KINDS = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
  "quote",
  "bill",
  "supplier_credit",
] as const;
export type Kind = (typeof KINDS)[number];

export const DIRECTION: Record<Kind, "sale" | "purchase"> = {
  invoice: "sale",
  credit_note: "sale",
  debit_note: "sale",
  proforma: "sale",
  quote: "sale",
  bill: "purchase",
  supplier_credit: "purchase",
};

export const SIGN: Record<Kind, 1 | -1 | 0> = {
  invoice: 1,
  credit_note: -1,
  debit_note: 1,
  proforma: 0,
  quote: 0,
  bill: 1,
  supplier_credit: -1,
};

// UNTDID 1001 document type codes; quote has none.
export const TYPE_CODE: Record<Kind, string | null> = {
  invoice: "380",
  credit_note: "381",
  debit_note: "383",
  proforma: "325",
  quote: null,
  bill: "380",
  supplier_credit: "381",
};

export const CREDIT_KINDS: readonly Kind[] = ["credit_note", "supplier_credit"];

export type LinkType = "credits" | "debits" | "converted_from";

// Pairs are [from, to].
export const LINK_PAIRS: Record<LinkType, readonly (readonly [Kind, Kind])[]> =
  {
    credits: [
      ["credit_note", "invoice"],
      ["credit_note", "debit_note"],
      ["supplier_credit", "bill"],
    ],
    debits: [["debit_note", "invoice"]],
    converted_from: [
      ["invoice", "quote"],
      ["proforma", "quote"],
      ["invoice", "proforma"],
    ],
  };

export function canLink(type: LinkType, from: Kind, to: Kind): boolean {
  return LINK_PAIRS[type].some(([f, t]) => f === from && t === to);
}

/**
 * The statuses of a document that counts as a record: issued (sales) and booked
 * (purchases). The one source of "issued or booked": credits, the open balance,
 * the period guard and the link targets all read it.
 */
export const RECORD_STATUSES: readonly string[] = ["issued", "booked"];

export const isRecordStatus = (status: string): boolean =>
  RECORD_STATUSES.includes(status);
