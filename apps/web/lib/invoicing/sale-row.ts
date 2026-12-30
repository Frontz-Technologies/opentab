export type SaleState =
  | "draft"
  | "published"
  | "sent"
  | "paid"
  | "cancelled"
  | "accepted"
  | "rejected"
  | "converted";

/** Maps a document summary to its display state. */
export function saleState(d: {
  status: string;
  sentAt: string | null;
  paymentState: string | null;
}): SaleState {
  // These are the statuses of a quote.
  if (["sent", "accepted", "rejected", "converted"].includes(d.status))
    return d.status as SaleState;
  if (d.status === "draft") {
    return "draft";
  }
  if (d.status === "void") {
    return "cancelled";
  }
  if (d.status === "issued") {
    if (d.paymentState === "paid") {
      return "paid";
    }
    if (d.sentAt !== null) {
      return "sent";
    }
    return "published";
  }
  throw new Error(`unknown sale status: ${d.status}`);
}

type SaleSummary = {
  id: string;
  status: string;
  issuer: string;
  number: string | null;
  counterpartyName: string | null;
  contactName: string | null;
  issueDate: string | null;
  dueDate: string | null;
  validUntil: string | null;
  currencyCode: string;
  exchangeRate: string | null;
  totals: { taxInclusiveTotal: string };
  openBalance: string | null;
  paymentState: string | null;
  sentAt: string | null;
};

export type SaleRow = {
  id: string;
  number: string | null;
  name: string;
  issueDate: string | null;
  dueDate: string | null;
  validUntil: string | null;
  total: string;
  openBalance: string;
  currencyCode: string;
  exchangeRate: string | null;
  state: SaleState;
  external: boolean;
};

/** Projects a document summary onto a list row. */
export function toSaleRow(d: SaleSummary): SaleRow {
  return {
    id: d.id,
    number: d.number,
    name: d.counterpartyName ?? d.contactName ?? "",
    issueDate: d.issueDate,
    dueDate: d.dueDate,
    validUntil: d.validUntil,
    total: d.totals.taxInclusiveTotal,
    openBalance: d.openBalance ?? "0.00",
    currencyCode: d.currencyCode,
    exchangeRate: d.exchangeRate,
    state: saleState(d),
    external: d.issuer === "external",
  };
}
