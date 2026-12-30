import {
  DEFAULT_PAGE_SIZE,
  paginationOffset,
  parsePage,
} from "@/lib/pagination";
import { SALE_SCREENS, type SaleKind } from "./sale-screen";

type Params = Record<string, string | string[] | undefined>;

/** The last page a URL can ask for; a larger number is shown as the last page of the list. */
const MAX_PAGE = 100_000;

export type SaleChip =
  | "all"
  | "draft"
  | "open"
  | "paid"
  | "overdue"
  | "issued"
  | "void"
  | "sent"
  | "accepted"
  | "rejected"
  | "converted";

const text = (v: string | string[] | undefined) =>
  typeof v === "string" ? v : undefined;

/** The chip a URL stands for; the old `?status=sent` means open. A credit note keeps only its own statuses. A quote keeps its own. */
export function saleChip(params: Params, kind: SaleKind = "invoice"): SaleChip {
  if (kind === "quote") {
    const status = text(params.status);
    return status === "draft" ||
      status === "sent" ||
      status === "accepted" ||
      status === "rejected" ||
      status === "converted"
      ? status
      : "all";
  }
  if (kind === "credit_note") {
    const status = text(params.status);
    return status === "draft" || status === "issued" || status === "void"
      ? status
      : "all";
  }
  if (text(params.filter) === "overdue") return "overdue";
  const status = text(params.status);
  if (status === "sent") return "open";
  return status === "draft" || status === "open" || status === "paid"
    ? status
    : "all";
}

/** The input of `search_invoices` or `search_credit_notes` for a list URL: one page of the whole list. A credit note or a quote sends `status`, never `view`. */
export function saleSearchInput(
  params: Params,
  today: string,
  kind: SaleKind = "invoice",
) {
  const chip = saleChip(params, kind);
  const query = text(params.q)?.slice(0, 100);
  const filter =
    kind !== "invoice"
      ? chip === "all"
        ? {}
        : { status: chip }
      : chip === "all"
        ? {}
        : { view: chip };
  return {
    ...filter,
    ...(query ? { query } : {}),
    today,
    limit: DEFAULT_PAGE_SIZE,
    offset: paginationOffset(Math.min(parsePage(params), MAX_PAGE)),
  };
}

/** The address of a chip on the kind's own path, with the search text kept. */
export function saleHref(
  chip: SaleChip,
  q: string,
  kind: SaleKind = "invoice",
): string {
  const path = SALE_SCREENS[kind].path;
  let href: string = path;
  if (chip === "overdue") href = `${path}?filter=overdue`;
  else if (chip !== "all") href = `${path}?status=${chip}`;
  if (!q) return href;
  return `${href}${href.includes("?") ? "&" : "?"}q=${encodeURIComponent(q)}`;
}
