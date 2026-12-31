import type { Kind } from "@/lib/books";

const PAGES: Partial<Record<Kind, string>> = {
  invoice: "/invoices",
  credit_note: "/credit-notes",
  quote: "/quotes",
};

/** The pages a write on a sale document changes; a credit note also changes an invoice. */
export function refreshOf(kind: Kind, id: string) {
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
