import {
  BILL_CHIPS,
  type BillChip,
  type BillNeedFilter,
} from "@/lib/expenses/bill-chips";

export interface BillListParams {
  chip: BillChip;
  needs?: BillNeedFilter;
  q: string;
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

export function billParams(raw: Raw): BillListParams {
  const status = first(raw.status);
  const needs = NEEDS_FILTERS.find((f) => f === first(raw.needs));
  return {
    chip: BILL_CHIPS.find((c) => c === status) ?? "all",
    ...(needs && { needs }),
    q: (first(raw.q) ?? "").trim().slice(0, 100),
    page: Math.max(1, Math.floor(Number(first(raw.page)) || 1)),
  };
}

/** The list's address; the defaults stay out, and a new filter starts at page 1. */
export function billHref(p: Omit<BillListParams, "page">): string {
  const query = new URLSearchParams();
  if (p.chip !== "all") query.set("status", p.chip);
  if (p.needs) query.set("needs", p.needs);
  if (p.q) query.set("q", p.q);
  const qs = query.toString();
  return qs ? `/expenses?${qs}` : "/expenses";
}
