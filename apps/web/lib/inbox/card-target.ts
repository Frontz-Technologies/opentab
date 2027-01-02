import type { Kind } from "@/lib/books";

export type CardTarget = {
  documentId: string | null;
  documentKind: Kind | null;
};

export const isPurchaseKind = (kind: Kind | null): boolean =>
  kind === "bill" || kind === "supplier_credit";

const NO_TARGET: CardTarget = { documentId: null, documentKind: null };

/**
 * Single source of card targets for the page and resolveFlag. A flag's own
 * target counts only inside the organisation (a broken id gives none); a flag
 * with none of its own takes what its source row now matches.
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
