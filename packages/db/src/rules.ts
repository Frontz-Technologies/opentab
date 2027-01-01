// The lists that the database CHECKs and the app both hold to. No Drizzle here:
// client code imports this file.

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

export type KindRule = {
  statuses: readonly string[];
  direction: "sale" | "purchase";
  typeCode: string | null;
  due: boolean;
  validUntil: "required" | "optional" | "forbidden";
  reason: "required" | "optional" | "forbidden";
  numberAlways?: boolean;
};

export const KIND_RULES: Record<Kind, KindRule> = {
  invoice: {
    statuses: ["draft", "issued", "void"],
    direction: "sale",
    typeCode: "380",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  credit_note: {
    statuses: ["draft", "issued", "void"],
    direction: "sale",
    typeCode: "381",
    due: false,
    validUntil: "forbidden",
    reason: "required",
  },
  debit_note: {
    statuses: ["draft", "issued", "void"],
    direction: "sale",
    typeCode: "383",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  proforma: {
    statuses: ["draft", "issued", "converted", "void"],
    direction: "sale",
    typeCode: "325",
    due: false,
    validUntil: "optional",
    reason: "forbidden",
  },
  quote: {
    statuses: ["draft", "sent", "accepted", "rejected", "converted"],
    direction: "sale",
    typeCode: null,
    due: false,
    validUntil: "required",
    reason: "forbidden",
    numberAlways: true,
  },
  bill: {
    statuses: ["booked", "void"],
    direction: "purchase",
    typeCode: "380",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  supplier_credit: {
    statuses: ["booked", "void"],
    direction: "purchase",
    typeCode: "381",
    due: false,
    validUntil: "forbidden",
    reason: "optional",
  },
};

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

/** UN/ECE rec 20 units of a line and a product. */
export const UNIT_CODES = [
  "C62",
  "HUR",
  "DAY",
  "E48",
  "MON",
  "KGM",
  "LTR",
  "MTR",
  "KMT",
  "MTK",
] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

/** VAT categories of a product; a sale line also takes L and M. */
export const LINE_CATEGORIES = ["S", "Z", "E", "AE", "K", "G", "O"] as const;
export const SALE_CATEGORIES = ["L", "M", ...LINE_CATEGORIES] as const;

/** `'a', 'b'`: a list as a CHECK writes it. */
export const quoted = (values: readonly string[]) =>
  values.map((v) => `'${v}'`).join(", ");
