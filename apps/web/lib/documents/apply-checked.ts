import { applyReconciled, findReplay, type ReconciledDoc } from "./apply";
import { withOrgLock } from "./lock";
import { reconcileDocument } from "./reconcile";
import type { Decision } from "./reconcile-types";
import { choiceOf } from "./settle-purchase";

export type CheckedResult =
  | { kind: "saved"; id: string; replayed: boolean }
  /** The user has this document already; nothing was written. */
  | {
      kind: "existing";
      decision: Extract<Decision, { kind: "link" | "review" }>;
    };

/**
 * Saves a document a person typed, after checking it against what they have.
 * It takes the organisation's turn once and decides inside it, so a second tab
 * or a sync cannot get in between the check and the write:
 * 1. an expense already saved under the key is returned (`replayed`);
 * 2. with `separate` the person said "keep it apart": it is saved as new;
 * 3. a match with an expense, or a review, is returned as `existing` and
 *    nothing is written;
 * 4. otherwise it is saved as new, and linked to a waiting record whose values
 *    and VAT agree (`applyReconciled`).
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

    const now = separate
      ? ({ kind: "new" } as const)
      : await reconcileDocument(orgId, doc.identity);
    if (
      now.kind === "review" ||
      (now.kind === "link" && now.target.type !== "source")
    ) {
      return { kind: "existing", decision: now };
    }
    const result = await applyReconciled(orgId, doc, {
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
