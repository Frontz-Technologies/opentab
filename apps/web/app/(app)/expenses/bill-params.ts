import { NEED_KINDS } from "@/lib/entities";
import { DEFAULT_PAGE_SIZE, paginationOffset } from "@/lib/pagination";

export const BILL_CHIPS = ["all", "unpaid", "paid", "void"] as const;
type BillChip = (typeof BILL_CHIPS)[number];

export const NEEDS_FILTERS = ["any", ...NEED_KINDS] as const;
export type NeedFilter = (typeof NEEDS_FILTERS)[number];

export interface BillListParams {
  chip: BillChip;
  needs?: NeedFilter;
  q: string;
  page: number;
}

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
    page: Math.min(
      Math.max(1, Math.floor(Number(first(raw.page)) || 1)),
      100_000,
    ),
  };
}

const CHIP_FILTERS = {
  all: { status: "booked" },
  unpaid: { view: "unpaid" },
  paid: { view: "paid" },
  void: { status: "void" },
} as const;

/** The input of `search_bills` for one page of the list. */
export function billSearchInput({ chip, needs, q, page }: BillListParams) {
  return {
    ...CHIP_FILTERS[chip],
    ...(needs && { needs }),
    ...(q && { query: q }),
    withNeedsCounts: true,
    limit: DEFAULT_PAGE_SIZE,
    offset: paginationOffset(page),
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
