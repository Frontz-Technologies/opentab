import { createLogger } from "@/lib/logging";
import type { FlagAction } from "./flags";

const log = createLogger("document-cards");

export type CardButton =
  | "use_source"
  | "keep_mine"
  | "not_duplicate"
  | "is_duplicate"
  | "mark_done"
  | "same_document"
  | "different";

export interface CardFacts {
  flagKind: string | null;
  /** The flag's stored `reason`; every review flag carries one. */
  reason: string | null;
  direction: "purchase" | "sale";
  /** The flag itself names an expense that exists; the row's match does not count. */
  ownExpense: boolean;
  canUseSource: boolean;
}

const REVIEW_KINDS = [
  "possible_duplicate",
  "amount_mismatch",
  "number_conflict",
];

/**
 * The one table that decides which buttons a card shows, in the order shown.
 * `several` never links: the flag names only the first of the documents that
 * fit, so a link would be a guess. A review flag without a reason throws.
 */
export function cardButtons(card: CardFacts): CardButton[] {
  const kind = card.flagKind;
  if (kind === null) return [];
  if (REVIEW_KINDS.includes(kind) && card.reason === null) {
    throw new Error(`A ${kind} flag has no reason`);
  }
  if (kind === "suggested_match") return ["same_document", "different"];
  if (card.direction === "sale") return ["mark_done"];
  if (kind === "amount_mismatch") {
    if (!card.ownExpense) return ["mark_done"];
    return card.canUseSource ? ["use_source", "keep_mine"] : ["keep_mine"];
  }
  if (kind === "possible_duplicate") {
    if (card.reason === "several") return ["not_duplicate", "mark_done"];
    return card.ownExpense ? ["not_duplicate", "is_duplicate"] : ["mark_done"];
  }
  return ["mark_done"];
}

/**
 * The facts of a card, built one way for the page and for the server guard so
 * they cannot disagree. `target` is the checked card target; the expense counts
 * as the flag's own only when it is the one the flag names.
 */
export function cardFactsOf(
  flag: {
    kind: string | null;
    reason: string | null;
    expenseId: string | null;
  },
  card: {
    direction: "purchase" | "sale";
    target: { expenseId: string | null };
    canUseSource: boolean;
  },
): CardFacts {
  return {
    flagKind: flag.kind,
    reason: flag.reason,
    direction: card.direction,
    ownExpense:
      flag.expenseId !== null && card.target.expenseId === flag.expenseId,
    canUseSource: card.canUseSource,
  };
}

/** The server action each button runs; one id per button. */
export const ACTION_OF: Record<CardButton, FlagAction> = {
  use_source: "use_source",
  keep_mine: "keep",
  not_duplicate: "not_duplicate",
  is_duplicate: "duplicate",
  mark_done: "dismiss",
  same_document: "same_document",
  different: "different",
};

/** Whether the table lets `action` run on this card; "Use myDATA values" is judged on the page, so it counts as available. */
export function allowsAction(card: CardFacts, action: FlagAction): boolean {
  return cardButtons({ ...card, canUseSource: true }).some(
    (b) => ACTION_OF[b] === action,
  );
}

/**
 * The buttons of a card for the page: a review flag the table refuses (it has
 * no reason) gets none and is logged, so one bad row never breaks the page.
 */
export function pageButtons(card: CardFacts): CardButton[] {
  try {
    return cardButtons(card);
  } catch {
    log.warn("a review flag has no reason, its card shows no buttons", {
      flagKind: card.flagKind,
    });
    return [];
  }
}
