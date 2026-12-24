// Seeded random business: the same sets are written into the old tables and into `document`.
export type Line = { net: number; rate: 0 | 6 | 13 | 24 };
export type Inv = {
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
export type Credit = {
  key: number;
  invoiceKey: number | null;
  date: string;
  status: "draft" | "issued" | "void";
  lines: Line[];
};
export type Bill = {
  key: number;
  category: 0 | 1 | null;
  date: string;
  status: "booked" | "void";
  currency: "EUR" | "USD";
  lines: Line[];
  withholdingCents: number;
};
export type SupplierCredit = {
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

const DATES = [
  "2025-12-31",
  "2026-01-01",
  "2026-02-15",
  "2026-03-31",
  "2026-04-01",
  "2026-05-20",
];
const RATES: (0 | 6 | 13 | 24)[] = [0, 6, 13, 24];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

export function genBusiness(seed: number): Business {
  const rnd = mulberry32(seed);
  const int = (min: number, max: number) =>
    min + Math.floor(rnd() * (max - min + 1));
  const pick = <T>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)];
  const date = () => pick(DATES);
  const currency = (): "EUR" | "USD" => (rnd() < 0.8 ? "EUR" : "USD");
  const category = () => pick<0 | 1 | null>([0, 1, null]);
  const line = (): Line => ({ net: int(100, 50000), rate: pick(RATES) });
  const lines = (): Line[] => Array.from({ length: int(1, 3) }, line);

  const invoices: Inv[] = [];
  for (let i = 0, n = int(4, 8); i < n; i++) {
    const ls = lines();
    const r = rnd();
    const status: Inv["status"] =
      r < 0.6 ? "issued" : r < 0.8 ? "void" : "draft";
    invoices.push({
      key: i + 1,
      contact: int(0, 2) as 0 | 1 | 2,
      date: date(),
      due: rnd() < 0.5 ? null : date(),
      currency: currency(),
      status,
      deleted: status === "draft" && rnd() < 0.3,
      lines: ls,
      paidCents:
        status === "issued" && rnd() < 0.5
          ? Math.round(rnd() * totals(ls).gross * 0.5)
          : 0,
      withholdingCents: 0,
    });
  }

  const credits: Credit[] = [];
  for (let i = 0, n = int(0, 5); i < n; i++) {
    let invoiceKey: number | null = null;
    if (rnd() < 0.8) {
      const open = invoices.filter((x) => x.status !== "draft");
      if (open.length > 0) invoiceKey = pick(open).key;
    }
    const inv = invoices.find((x) => x.key === invoiceKey);
    const ls = inv
      ? rnd() < 0.4
        ? inv.lines.map((l) => ({ ...l }))
        : [{ ...pick(inv.lines) }]
      : lines();
    const r = rnd();
    credits.push({
      key: i + 1,
      invoiceKey,
      date: date(),
      status: r < 0.7 ? "issued" : r < 0.85 ? "draft" : "void",
      lines: ls,
    });
  }

  // Withholding only where no credit points: the old tables know no withholding, so
  // "fully credited" would compare different totals.
  const credited = new Set(credits.map((c) => c.invoiceKey));
  for (const inv of invoices) {
    if (!credited.has(inv.key) && rnd() < 0.25)
      inv.withholdingCents = Math.round(totals(inv.lines).net * 0.2);
  }

  const bills: Bill[] = [];
  for (let i = 0, n = int(2, 6); i < n; i++) {
    const ls = lines();
    bills.push({
      key: i + 1,
      category: category(),
      date: date(),
      status: rnd() < 0.85 ? "booked" : "void",
      currency: currency(),
      lines: ls,
      withholdingCents: rnd() < 0.25 ? Math.round(totals(ls).net * 0.2) : 0,
    });
  }

  const supplierCredits: SupplierCredit[] = [];
  for (let i = 0, n = int(0, 3); i < n; i++) {
    supplierCredits.push({
      key: i + 1,
      category: category(),
      date: date(),
      lines: lines(),
    });
  }
  return { invoices, credits, bills, supplierCredits };
}
