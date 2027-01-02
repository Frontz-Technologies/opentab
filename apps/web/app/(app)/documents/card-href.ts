import type { CardTarget } from "@/lib/inbox";

const BASE = {
  bill: "expenses",
  supplier_credit: "expenses",
  invoice: "invoices",
  credit_note: "credit-notes",
} as const;

/** Where the title of a card links: its document's page. */
export function cardHref({
  documentId,
  documentKind,
}: CardTarget): string | null {
  const base = BASE[documentKind as keyof typeof BASE];
  return documentId && base ? `/${base}/${documentId}` : null;
}

/** The target when it is a bill or supplier credit: only those take a fix. */
export function purchaseOf({ documentId, documentKind }: CardTarget) {
  return documentKind === "bill" || documentKind === "supplier_credit"
    ? { documentId, documentKind }
    : null;
}
