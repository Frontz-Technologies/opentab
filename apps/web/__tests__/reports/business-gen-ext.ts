// Drafted by the local model, reviewed and kept as is: a seeded random business with
// what the old tables cannot hold (stamp duty, fees, debit notes, a credit over two
// invoices, near-full credits, documents without a contact or a name). All money in cents.
export type ExtSale = {
  key: number;
  kind: "invoice" | "debit_note";
  status: "draft" | "issued" | "void";
  contact: 0 | 1 | 2 | null;
  name: string | null;
  taxId: string | null;
  date: string;
  due: string;
  net: number;
  rate: 0 | 6 | 13 | 24;
  other: number;
  withholding: number;
  paid: number;
};
export type ExtCredit = {
  key: number;
  status: "draft" | "issued" | "void";
  date: string;
  net: number;
  rate: 0 | 6 | 13 | 24;
  links: { saleKey: number; share: number }[];
  trim: 0 | 2 | 6;
};
export type ExtPurchase = {
  key: number;
  kind: "bill" | "supplier_credit";
  status: "booked" | "void";
  category: 0 | 1 | null;
  date: string;
  net: number;
  rate: 0 | 6 | 13 | 24;
  other: number;
  withholding: number;
};
export type ExtBusiness = {
  sales: ExtSale[];
  credits: ExtCredit[];
  purchases: ExtPurchase[];
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function genExt(seed: number): ExtBusiness {
  const rnd = mulberry32(seed);
  const int = (min: number, max: number) =>
    min + Math.floor(rnd() * (max - min + 1));
  const pick = <T>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)];
  const DATES = [
    "2025-12-31",
    "2026-01-01",
    "2026-02-15",
    "2026-03-31",
    "2026-04-01",
    "2026-05-20",
  ];
  const DUES = ["2026-03-01", "2026-04-10", "2026-04-15", "2026-05-15"];
  const rates: (0 | 6 | 13 | 24)[] = [0, 6, 13, 24];

  const sales: ExtSale[] = [];
  const n = int(4, 8);
  for (let i = 1; i <= n; i++) {
    const kind = rnd() < 0.2 ? "debit_note" : "invoice";
    const r = rnd();
    const status = r < 0.6 ? "issued" : r < 0.85 ? "void" : "draft";
    const contact = rnd() < 0.3 ? null : (int(0, 2) as 0 | 1 | 2);
    const name = contact === null ? pick(["Alpha", "Beta", null]) : null;
    const taxId = contact === null ? pick(["111", "222", null]) : null;
    const net = int(100, 50000);
    const rate = pick(rates);
    const other = rnd() < 0.3 ? int(50, 500) : 0;
    const withholding = rnd() < 0.2 ? Math.round(net * 0.2) : 0;
    let paid = 0;
    if (status === "issued" && rnd() < 0.4) {
      const gross = Math.round(net * (1 + rate / 100)) + other - withholding;
      paid = Math.round(int(0, gross) / 2);
    }
    sales.push({
      key: i,
      kind,
      status,
      contact,
      name,
      taxId,
      date: pick(DATES),
      due: pick(DUES),
      net,
      rate,
      other,
      withholding,
      paid,
    });
  }

  const credits: ExtCredit[] = [];
  const m = int(0, 4);
  for (let i = 1; i <= m; i++) {
    const r = rnd();
    const status = r < 0.7 ? "issued" : r < 0.85 ? "draft" : "void";
    const net = int(100, 50000);
    const rate = pick(rates);
    const pool = sales.filter((s) => s.status !== "draft");
    const links: { saleKey: number; share: number }[] = [];
    if (pool.length > 0 && rnd() >= 0.15) {
      if (rnd() < 0.35) {
        const a = Math.floor(rnd() * pool.length);
        let b = Math.floor(rnd() * pool.length);
        if (b === a) b = (b + 1) % pool.length;
        links.push(
          { saleKey: pool[a].key, share: 40 },
          { saleKey: pool[b].key, share: 60 },
        );
      } else {
        links.push({ saleKey: pick(pool).key, share: 100 });
      }
    }
    credits.push({
      key: i,
      status,
      date: pick(DATES),
      net,
      rate,
      links,
      trim: pick([0, 0, 2, 6]),
    });
  }

  const purchases: ExtPurchase[] = [];
  const k = int(2, 6);
  for (let i = 1; i <= k; i++) {
    const kind = rnd() < 0.2 ? "supplier_credit" : "bill";
    const status =
      kind === "supplier_credit" ? "booked" : rnd() < 0.85 ? "booked" : "void";
    const category = pick<0 | 1 | null>([0, 1, null]);
    const net = int(100, 50000);
    const rate = pick(rates);
    const other = rnd() < 0.25 ? int(50, 500) : 0;
    const withholding =
      kind === "supplier_credit" ? 0 : rnd() < 0.2 ? Math.round(net * 0.2) : 0;
    purchases.push({
      key: i,
      kind,
      status,
      category,
      date: pick(DATES),
      net,
      rate,
      other,
      withholding,
    });
  }

  return { sales, credits, purchases };
}
