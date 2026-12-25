import type { Db } from "@opentab/db";
import { applyReconciled, findReplay, type ReconciledDoc } from "./apply";
import { withOrgLock } from "./lock";
import { reconcileDocument } from "./reconcile";
import type { Decision } from "./reconcile-types";
import { choiceOf } from "./settle-purchase";
import { raiseSuggestion } from "./suggest";

export type CheckedResult =
  | { kind: "saved"; id: string; replayed: boolean }
  /** The user has this document already; nothing was written. */
  | {
      kind: "existing";
      decision: Extract<Decision, { kind: "link" | "review" }>;
    };

/** A decision that stops a typed save: the user has the document, or a person must look. */
export function isExisting(
  decision: Decision,
): decision is Extract<Decision, { kind: "link" | "review" }> {
  return (
    decision.kind === "review" ||
    (decision.kind === "link" && decision.target.type !== "source")
  );
}

/** The document's insert, followed by the card that names the older expense. */
function withCard(
  orgId: string,
  doc: ReconciledDoc,
  olderId: string,
  olderIsBill?: true,
): ReconciledDoc {
  return {
    ...doc,
    insert: async (tx, key) => {
      const id = await doc.insert(tx, key);
      if (typeof id === "string") {
        const amount = doc.identity.amount ?? "0";
        await raiseSuggestion(
          tx,
          orgId,
          { rowId: null, amount },
          id,
          olderId,
          olderIsBill,
        );
      }
      return id;
    },
  };
}

/**
 * Saves a person-typed document after checking it against what they already
 * have. Takes the organisation's turn once, so no other tab or sync can slip
 * between the check and the write. idempotencyKey must be unique to one form
 * attempt. Returns `replayed` for a key already saved, or `existing` (nothing
 * written) for a match or review; `separate` saves it as new without the
 * check. Otherwise it is saved as new and linked to a waiting record whose
 * values and VAT agree (applyReconciled); a possible no-number duplicate gets
 * its "possibly the same as" card in the same transaction. Nothing is sent to a
 * tax system. Not inside an open scope: the organisation's turn goes outside,
 * scopes inside.
 */
export function applyChecked(
  db: Db,
  orgId: string,
  doc: ReconciledDoc,
  options: { idempotencyKey: string; separate: boolean },
): Promise<CheckedResult> {
  const { idempotencyKey, separate } = options;
  return withOrgLock(orgId, async () => {
    const replayed = await findReplay(
      db,
      orgId,
      idempotencyKey,
      doc.identity,
      undefined,
    );
    if (replayed) return { kind: "saved", id: replayed, replayed: true };

    const now: Decision = separate
      ? { kind: "new" }
      : await reconcileDocument(db, orgId, doc.identity);
    if (isExisting(now)) return { kind: "existing", decision: now };
    const toWrite =
      now.kind === "new" && now.suggestion
        ? withCard(
            orgId,
            doc,
            now.suggestion.expenseId,
            now.suggestion.document,
          )
        : doc;
    const result = await applyReconciled(db, orgId, toWrite, {
      resolve: choiceOf(now),
      idempotencyKey,
    });
    if (result.kind === "created") {
      return { kind: "saved", id: result.id, replayed: !!result.replayed };
    }
    // The waiting record went away between the decision and the write.
    if (result.kind === "changed" && result.decision.kind !== "new") {
      return { kind: "existing", decision: result.decision };
    }
    if (result.kind === "review") {
      return { kind: "existing", decision: result.decision };
    }
    const alone = await applyReconciled(db, orgId, doc, {
      resolve: { kind: "new" },
      idempotencyKey,
    });
    if (alone.kind !== "created") throw new Error("The expense was not saved");
    return { kind: "saved", id: alone.id, replayed: !!alone.replayed };
  });
}
