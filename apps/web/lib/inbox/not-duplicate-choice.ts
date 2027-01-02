import type { Decision } from "./reconcile-types";

export type NotDuplicateChoice =
  | { kind: "new" }
  | {
      kind: "link";
      target: { type: "purchase"; id: string };
      via: "uid" | "mark";
    };

/**
 * Not a duplicate keeps the link only when the same UID or MARK already holds
 * these values in another expense; otherwise it books its own expense.
 */
export function chooseForNotDuplicate(
  decision: Decision,
  rejectedDocumentId: string | null,
): NotDuplicateChoice {
  if (
    decision.kind === "link" &&
    decision.target.type === "purchase" &&
    decision.via !== "number_amount" &&
    decision.target.id !== rejectedDocumentId
  ) {
    return {
      kind: "link",
      target: { type: "purchase", id: decision.target.id },
      via: decision.via,
    };
  }
  return { kind: "new" };
}
