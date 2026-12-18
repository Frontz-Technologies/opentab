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
): ReconciledDoc {
  return {
    ...doc,
    insert: async (tx, key) => {
      const id = await doc.insert(tx, key);
      if (typeof id === "string") {
        const amount = doc.identity.amount ?? "0";
        await raiseSuggestion(tx, orgId, { rowId: null, amount }, id, olderId);
      }
      return id;
    },
  };
}

/**
 * Saves a document a person typed, after checking it against what they have.
 * It takes the organisation's turn once and decides inside it, so a second tab
 * or a sync cannot get in between the check and the write:
 * 1. an expense already saved under the key is returned (`replayed`);
 * 2. with `separate` the person said "keep it apart": it is saved as new;
 * 3. a match with an expense, or a review, is returned as `existing` and
 *    nothing is written;
 * 4. otherwise it is saved as new, and linked to a waiting record whose values
 *    and VAT agree (`applyReconciled`). When it may be an expense the user has
 *    without a number, its "possibly the same as" card is raised in the same
 *    transaction as the insert (never blocks the save).
 *
 * The key must be unique to one form attempt. Nothing is sent to a tax system.
 */
export function applyChecked(
  orgId: string,
  doc: ReconciledDoc,
  options: { idempotencyKey: string; separate: boolean },
): Promise<CheckedResult> {
  const { idempotencyKey, separate } = options;
  return withOrgLock(orgId, async () => {
    const replayed = await findReplay(
      orgId,
      idempotencyKey,
      doc.identity,
      undefined,
    );
    if (replayed) return { kind: "saved", id: replayed, replayed: true };

    const now: Decision = separate
      ? { kind: "new" }
      : await reconcileDocument(orgId, doc.identity);
    if (isExisting(now)) return { kind: "existing", decision: now };
    const toWrite =
      now.kind === "new" && now.suggestion
        ? withCard(orgId, doc, now.suggestion.expenseId)
        : doc;
    const result = await applyReconciled(orgId, toWrite, {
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
    const alone = await applyReconciled(orgId, doc, {
      resolve: { kind: "new" },
      idempotencyKey,
    });
    if (alone.kind !== "created") throw new Error("The expense was not saved");
    return { kind: "saved", id: alone.id, replayed: !!alone.replayed };
  });
}
