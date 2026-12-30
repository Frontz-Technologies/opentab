import {
  BILL_CHIPS,
  type BillChip,
  type BillNeedFilter,
} from "@/lib/expenses/bill-chips";

export interface BillListParams {
  chip: BillChip;
  needs?: BillNeedFilter;
  q: string;
  from?: string;
  to?: string;
  page: number;
}

export const NEEDS_FILTERS: readonly BillNeedFilter[] = [
  "any",
  "receipt",
  "category",
  "vat",
];

type Raw = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

/** A real calendar day, so a typed address cannot make the query fail. */
function day(v: string | undefined): string | undefined {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const at = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(v)
    ? v
    : undefined;
}

export function billParams(raw: Raw): BillListParams {
  const status = first(raw.status);
  const needs = NEEDS_FILTERS.find((f) => f === first(raw.needs));
  const from = day(first(raw.from));
  const to = day(first(raw.to));
  return {
    chip: BILL_CHIPS.find((c) => c === status) ?? "all",
    ...(needs && { needs }),
    q: (first(raw.q) ?? "").trim().slice(0, 100),
    ...(from && { from }),
    ...(to && { to }),
    page: Math.max(1, Math.floor(Number(first(raw.page)) || 1)),
  };
}

/** The list's address; the defaults stay out, and a new filter starts at page 1. */
export function billHref(p: Omit<BillListParams, "page">): string {
  const query = new URLSearchParams();
  if (p.chip !== "all") query.set("status", p.chip);
  if (p.needs) query.set("needs", p.needs);
  if (p.q) query.set("q", p.q);
  if (p.from) query.set("from", p.from);
  if (p.to) query.set("to", p.to);
  const qs = query.toString();
  return qs ? `/expenses?${qs}` : "/expenses";
}
