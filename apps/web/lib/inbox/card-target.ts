import type { Kind } from "@/lib/books";

export type CardTarget = {
  documentId: string | null;
  documentKind: Kind | null;
};

export const isPurchaseKind = (kind: Kind | null): boolean =>
  kind === "bill" || kind === "supplier_credit";

const NO_TARGET: CardTarget = { documentId: null, documentKind: null };

/**
 * Card target for page and `resolveFlag`: the flag's own, else its row's match.
 * An own id outside the organisation gives none.
 */
export function cardTarget(
  own: CardTarget,
  matched: CardTarget,
  known: (id: string) => boolean,
): CardTarget {
  const from = own.documentId ? own : matched;
  return from.documentId && known(from.documentId) ? from : NO_TARGET;
}

/** What a source row is linked to: its document and that one's kind. */
export function matchedTargetOf(
  doc: { documentId: string | null } | undefined,
  kind?: Kind,
): CardTarget {
  return kind && doc?.documentId
    ? { documentId: doc.documentId, documentKind: kind }
    : NO_TARGET;
}
