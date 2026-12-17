import type { Decision } from "./reconcile-types";

export type NotDuplicateChoice =
  | { kind: "new" }
  | {
      kind: "link";
      target: { type: "expense"; id: string };
      via: "uid" | "mark";
    };

/**
 * What "Not a duplicate" may do with a record, after the person said it is not
 * the document on the card. It keeps a link only when the same UID or MARK
 * already holds these values in an expense other than the rejected one.
 * Everything else (a number match, a waiting record, the rejected expense, any
 * review) books the record as its own expense.
 */
export function chooseForNotDuplicate(
  decision: Decision,
  rejectedExpenseId: string | null,
): NotDuplicateChoice {
  if (
    decision.kind === "link" &&
    decision.target.type === "expense" &&
    decision.via !== "number_amount" &&
    decision.target.id !== rejectedExpenseId
  ) {
    return {
      kind: "link",
      target: { type: "expense", id: decision.target.id },
      via: decision.via,
    };
  }
  return { kind: "new" };
}
