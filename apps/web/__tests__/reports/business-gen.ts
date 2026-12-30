// The rows of one business, as `seedBusiness` writes them into `document`.
export type Line = { net: number; rate: 0 | 6 | 13 | 24 };
type Inv = {
  key: number;
  contact: 0 | 1 | 2;
  date: string;
  due: string | null;
  currency: "EUR" | "USD";
  status: "draft" | "issued" | "void";
  deleted: boolean;
  lines: Line[];
  paidCents: number;
  withholdingCents: number;
};
type Credit = {
  key: number;
  invoiceKey: number | null;
  date: string;
  status: "draft" | "issued" | "void";
  lines: Line[];
};
type Bill = {
  key: number;
  category: 0 | 1 | null;
  date: string;
  status: "booked" | "void";
  currency: "EUR" | "USD";
  lines: Line[];
  withholdingCents: number;
};
type SupplierCredit = {
  key: number;
  category: 0 | 1 | null;
  date: string;
  lines: Line[];
};
export type Business = {
  invoices: Inv[];
  credits: Credit[];
  bills: Bill[];
  supplierCredits: SupplierCredit[];
};

export function vatCents(l: Line): number {
  return Math.round((l.net * l.rate) / 100);
}

export function totals(lines: Line[]): {
  net: number;
  vat: number;
  gross: number;
} {
  let net = 0;
  let vat = 0;
  for (const l of lines) {
    net += l.net;
    vat += vatCents(l);
  }
  return { net, vat, gross: net + vat };
}
