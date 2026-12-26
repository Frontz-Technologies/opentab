import {
  DEFAULT_PAGE_SIZE,
  paginationOffset,
  parsePage,
} from "@/lib/pagination";

type Params = Record<string, string | string[] | undefined>;

/** The last page a URL can ask for; a larger number is shown as the last page of the list. */
const MAX_PAGE = 100_000;

export type SaleChip = "all" | "draft" | "open" | "paid" | "overdue";

const text = (v: string | string[] | undefined) =>
  typeof v === "string" ? v : undefined;

/** The chip a URL stands for; the old `?status=sent` means open. */
export function saleChip(params: Params): SaleChip {
  if (text(params.filter) === "overdue") return "overdue";
  const status = text(params.status);
  if (status === "sent") return "open";
  return status === "draft" || status === "open" || status === "paid"
    ? status
    : "all";
}

/** The input of `search_invoices` for a list URL: one page of the whole list. */
export function saleSearchInput(params: Params, today: string) {
  const chip = saleChip(params);
  const query = text(params.q)?.slice(0, 100);
  return {
    ...(chip === "all" ? {} : { view: chip }),
    ...(query ? { query } : {}),
    today,
    limit: DEFAULT_PAGE_SIZE,
    offset: paginationOffset(Math.min(parsePage(params), MAX_PAGE)),
  };
}

/** The address of a chip, with the search text kept. */
export function saleHref(chip: SaleChip, q: string): string {
  let href = "/invoices";
  if (chip === "overdue") href = "/invoices?filter=overdue";
  else if (chip !== "all") href = `/invoices?status=${chip}`;
  if (!q) return href;
  return `${href}${href.includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}`;
}
