import { PURCHASE_KINDS, type Kind } from "@/lib/books";

const PAGES: Partial<Record<Kind, string>> = {
  invoice: "/invoices",
  credit_note: "/credit-notes",
  quote: "/quotes",
};

/** An expense changes the list, its page, the inbox and the figures. */
const PURCHASE_PAGES = [
  { path: "/expenses", layout: true as const },
  "/inbox",
  "/dashboard",
  "/reports",
];

/** The pages a write on a document changes; a credit note also changes an invoice. */
export function refreshOf(kind: Kind, id: string) {
  if (PURCHASE_KINDS.includes(kind)) return PURCHASE_PAGES;
  const list = PAGES[kind];
  if (!list) return [];
  return [
    list,
    `${list}/${id}`,
    ...(kind === "credit_note"
      ? [{ path: "/invoices", layout: true as const }]
      : []),
  ];
}
