/** The words of the expense list's filters; client code reads them without the queries. */
export const BILL_CHIPS = ["all", "unpaid", "paid", "void"] as const;
export type BillChip = (typeof BILL_CHIPS)[number];

export const NEED_KINDS = ["receipt", "category", "vat"] as const;
export type BillNeed = (typeof NEED_KINDS)[number];
export type BillNeedFilter = BillNeed | "any";
