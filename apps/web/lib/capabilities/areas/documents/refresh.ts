import type { Kind } from "@/lib/books";

const PAGES: Partial<Record<Kind, string>> = {
  invoice: "/invoices",
  credit_note: "/credit-notes",
  quote: "/quotes",
};

/**
 * The pages a write on one sale document changes: its list and itself, and for
 * a credit note also the open amount of its invoice. The expense screens still
 * refresh their own.
 */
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
