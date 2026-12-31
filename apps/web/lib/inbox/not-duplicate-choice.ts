import type { Decision } from "./reconcile-types";

export type NotDuplicateChoice =
  | { kind: "new" }
  | {
      kind: "link";
      target: { type: "expense"; id: string };
      via: "uid" | "mark";
    };

/**
 * Not a duplicate keeps the link only when the same UID or MARK already holds
 * these values in another expense; otherwise it books its own expense.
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
