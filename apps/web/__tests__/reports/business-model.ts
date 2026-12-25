import type { ExtBusiness, ExtCredit, ExtSale } from "./business-gen-ext";

// What the readers must say about an ExtBusiness, worked out in plain TypeScript with
// cents and the rules of the spec, never with the SQL under test.

export const vatOf = (net: number, rate: number) =>
  Math.round((net * rate) / 100);
export const payableOf = (s: ExtSale) =>
  s.net + vatOf(s.net, s.rate) + s.other - s.withholding;

/** A credit as it is written: its own net and rate, and the amount of each link in cents. */
export function resolveCredit(biz: ExtBusiness, c: ExtCredit) {
  const target = biz.sales.find((s) => s.key === c.links[0]?.saleKey);
  const near = c.links.length === 1 && c.trim > 0 && target;
  const net = near ? target.net : c.net;
  const rate = near ? target.rate : c.rate;
  const gross = net + vatOf(net, rate);
  const first = Math.round((gross * (c.links[0]?.share ?? 100)) / 100);
  const amounts = near
    ? [payableOf(target) - c.trim]
    : c.links.length === 2
      ? [first, gross - first]
      : [gross];
  return {
    net,
    rate,
    contact: target?.contact ?? null,
    name: target?.name ?? null,
    taxId: target?.taxId ?? null,
    links: c.links.map((l, i) => ({ saleKey: l.saleKey, amount: amounts[i] })),
  };
}

type Range = readonly [string, string];
const within = (d: string, [a, b]: Range) => d >= a && d <= b;
const by = <T>(rows: T[], key: (r: T) => string) => {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
};

export function expected(
  biz: ExtBusiness,
  opts: { reclaims: boolean; range: Range; today: string },
) {
  const credits = biz.credits.map((c) => ({ c, r: resolveCredit(biz, c) }));
  // Credited amount of a sale: link amounts of issued credits.
  const creditedOf = (key: number) =>
    credits
      .filter(({ c }) => c.status === "issued")
      .flatMap(({ r }) => r.links)
      .filter((l) => l.saleKey === key)
      .reduce((n, l) => n + l.amount, 0);
  const fully = (s: ExtSale) => {
    const credited = creditedOf(s.key);
    return payableOf(s) > 0 && credited > 0 && credited >= payableOf(s) - 5;
  };
  const saleCounts = (s: ExtSale) =>
    s.status === "issued" || (s.status === "void" && fully(s));
  const counted = (key: number) => {
    const s = biz.sales.find((x) => x.key === key)!;
    return !(s.status === "void" && !fully(s));
  };

  // Every counted sale row: sign and weight 1; every counted credit: its share.
  type Row = {
    who: [string, string]; // [group key, display name]
    date: string;
    sign: number;
    net: number;
    rate: number;
    isSale: boolean;
  };
  const rows: Row[] = [];
  const whoOf = (
    contact: number | null,
    name: string | null,
    taxId: string | null,
  ): [string, string] =>
    contact !== null
      ? [`c${contact}`, `C${contact}`]
      : [`n:${name}|${taxId}`, name ?? taxId ?? ""];
  for (const s of biz.sales)
    if (saleCounts(s))
      rows.push({
        who: whoOf(s.contact, s.name, s.taxId),
        date: s.date,
        sign: 1,
        net: s.net,
        rate: s.rate,
        isSale: true,
      });
  for (const { c, r } of credits) {
    if (c.status !== "issued") continue;
    // The credit's own total; what is linked to documents that do not count falls away from it.
    const own = r.net + vatOf(r.net, r.rate);
    const share =
      r.links.length === 0
        ? 1
        : Math.max(
            1 -
              r.links
                .filter((l) => !counted(l.saleKey))
                .reduce((n, l) => n + l.amount, 0) /
                own,
            0,
          );
    if (share === 0) continue;
    rows.push({
      who: whoOf(r.contact, r.name, r.taxId),
      date: c.date,
      sign: -share,
      net: r.net,
      rate: r.rate,
      isSale: false,
    });
  }
  const inRange = rows.filter((x) => within(x.date, opts.range));
  const money = (cents: number) => cents / 100;

  const clients = [...by(inRange, (x) => x.who[0]).values()]
    .map(
      (g) =>
        [
          g[0].who[1],
          money(g.reduce((n, x) => n + x.sign * x.net, 0)),
        ] as const,
    )
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
  const vatRows = (list: { sign: number; net: number; rate: number }[]) =>
    [...by(list, (x) => String(x.rate)).values()]
      .map((g) => ({
        rate: g[0].rate,
        base: money(g.reduce((n, x) => n + x.sign * x.net, 0)),
        vat: money(g.reduce((n, x) => n + x.sign * vatOf(x.net, x.rate), 0)),
      }))
      .sort((a, b) => b.rate - a.rate);

  const owedRows = biz.sales
    .filter((s) => s.status === "issued")
    .map((s) => ({
      s,
      open: fully(s)
        ? 0
        : Math.max(payableOf(s) - s.paid - creditedOf(s.key), 0),
    }))
    .filter((x) => x.open > 0);
  const late = owedRows.filter((x) => x.s.due < opts.today);

  const bought = biz.purchases.filter(
    (p) => p.status === "booked" && within(p.date, opts.range),
  );
  const cost = (p: (typeof bought)[number]) =>
    (p.kind === "bill" ? 1 : -1) *
    (opts.reclaims ? p.net + p.other : p.net + vatOf(p.net, p.rate) + p.other);
  const catName = (i: 0 | 1 | null) =>
    i === null ? "Uncategorized" : `Cat${i}`;

  return {
    revenue: {
      total: money(inRange.reduce((n, x) => n + x.sign * x.net, 0)),
      count: inRange.filter((x) => x.isSale).length,
    },
    clients,
    outputVat: vatRows(inRange),
    owed: {
      total: money(owedRows.reduce((n, x) => n + x.open, 0)),
      count: owedRows.length,
      overdueTotal: money(late.reduce((n, x) => n + x.open, 0)),
      overdueCount: late.length,
    },
    expenseTotal: {
      total: money(bought.reduce((n, p) => n + cost(p), 0)),
      count: bought.length,
    },
    categories: [...by(bought, (p) => catName(p.category)).entries()]
      .map(
        ([name, g]) =>
          [name, money(g.reduce((n, p) => n + cost(p), 0))] as const,
      )
      .sort((a, b) => a[0].localeCompare(b[0])),
    inputVat: vatRows(
      bought.map((p) => ({
        sign: p.kind === "bill" ? 1 : -1,
        net: p.net,
        rate: p.rate,
      })),
    ),
  };
}
