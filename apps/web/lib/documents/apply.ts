import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense, nextVersion } from "@/lib/expenses";
import { assertExpenseCategoryInOrg } from "@/lib/security";
import { bookedVatAgrees } from "./booked-vat";
import { claimRow, expenseHeldBy, inOneTransaction, openFlagOn } from "./claim";
import { diffIdentities, valueDifferences } from "./differences";
import { identityOfExpense, identityOfRow } from "./identity";
import { linkDocumentToExpense, type Tx } from "./link";
import { withOrgLock } from "./lock";
import { reconcileDocument, type ReconcileOptions } from "./reconcile";
import type {
  Decision,
  Difference,
  DocumentIdentity,
  Target,
  WriteFailure,
} from "./reconcile-types";
import { keyOf, sameDecision } from "./same-decision";

export type { WriteFailure };

/** How the arriving document reaches the books. */
export interface ReconciledDoc {
  entity: "expense";
  identity: DocumentIdentity;
  /** Insert in tx under key, no FX or network. Returns the id, or a failure (rolls the tx back). */
  insert(tx: Tx, idempotencyKey: string): Promise<string | WriteFailure>;
  /** Attach to an existing expense in tx. Absent: only empty fields of `fill` are set. */
  link?(tx: Tx, expenseId: string): Promise<string | WriteFailure>;
}

export interface ApplyOptions {
  /** The decision a person saw; when it moved, nothing is written (`changed`). */
  expect?: Decision;
  /** The person's choice, applied without deciding again (with `expect`: after checking it). */
  resolve?: { kind: "new" } | { kind: "link"; target: Target };
  idempotencyKey: string;
  /** What a link without `doc.link` may still fill; only empty fields change. */
  fill?: { categoryId?: string; description?: string; paymentDate?: string };
  reconcile?: ReconcileOptions;
}

export type ApplyResult =
  | { kind: "created" | "linked"; id: string; replayed?: true }
  | { kind: "review"; decision: Extract<Decision, { kind: "review" }> }
  | { kind: "changed"; decision: Decision };

/** Runs `work` in one transaction; a failure or a null rolls everything back. */
async function writeInTx(
  work: (tx: Tx) => Promise<string | WriteFailure | null>,
): Promise<string | WriteFailure | null> {
  let outcome: string | WriteFailure | null = null;
  await inOneTransaction(async (tx) => {
    outcome = await work(tx);
    return typeof outcome === "string" ? outcome : null;
  });
  return outcome;
}

/** Fills only the fields the expense leaves empty. Null when it is gone. */
async function fillExpense(
  tx: Tx,
  orgId: string,
  expenseId: string,
  fill: ApplyOptions["fill"],
): Promise<string | null> {
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return null;
  const set: Partial<typeof expenses.$inferInsert> = {};
  if (fill?.categoryId && !expense.categoryId) set.categoryId = fill.categoryId;
  if (fill?.description && !expense.description) {
    set.description = fill.description;
  }
  if (fill?.paymentDate && !expense.paymentDate) {
    set.paymentDate = fill.paymentDate;
  }
  if (Object.keys(set).length > 0) {
    await tx
      .update(expenses)
      .set({ ...set, updatedAt: nextVersion(expense.updatedAt) })
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  }
  return expenseId;
}

/**
 * What differs between the expense a write failed against and the arriving
 * document. Null when there is no such expense in this org.
 */
async function differencesAgainst(
  orgId: string,
  expenseId: string | undefined,
  identity: DocumentIdentity,
): Promise<Difference[] | null> {
  if (!expenseId) return null;
  const [row] = await db
    .select({ expense: expenses, countryCode: organisations.countryCode })
    .from(expenses)
    .innerJoin(organisations, eq(organisations.id, expenses.orgId))
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!row) return null;
  return valueDifferences(
    diffIdentities(identityOfExpense(row.expense, row.countryCode), identity),
  );
}

/** A link target must still exist: an expense, or a waiting record without a flag. */
async function targetExists(orgId: string, target: Target): Promise<boolean> {
  if (target.type === "expense") {
    const [e] = await db
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.id, target.id), eq(expenses.orgId, orgId)));
    return !!e;
  }
  if (target.type === "source") {
    const [r] = await db
      .select({ id: inboundDocuments.id })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, target.id),
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
          notExists(openFlagOn(orgId)),
        ),
      );
    return !!r;
  }
  throw new Error(`A ${target.type} target is not written here`);
}

/**
 * Writes the new expense and links the waiting record to it when their
 * values and VAT agree; otherwise the expense is written alone and the waiting
 * record stays waiting (a person's link to it then does not link it). The
 * expense the key already holds is locked first, then both rows
 * in id order, so two arrivals of one pair cannot wait on
 * each other. Null when the waiting record is gone or taken.
 */
async function insertAndLinkWaiting(
  tx: Tx,
  orgId: string,
  doc: ReconciledDoc,
  key: string,
  waitingId: string,
): Promise<string | WriteFailure | null> {
  // The expense the key already holds is locked before the records, as everywhere.
  const held = await expenseHeldBy(tx, orgId, key);
  if (held) await lockExpense(tx, orgId, held);
  const ids = [doc.identity.rowId, waitingId].filter(
    (id): id is string => !!id,
  );
  await tx
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.orgId, orgId), inArray(inboundDocuments.id, ids)),
    )
    .orderBy(asc(inboundDocuments.id))
    .for("update");
  const [waiting] = await tx
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, waitingId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  if (!waiting) return null;
  const id = await doc.insert(tx, key);
  if (typeof id !== "string") return id;
  // A waiting record with other values or VAT than the new expense is not linked
  // here: it stays waiting, and its own turn links it with the usual VAT fill
  // or raises a card that names the expense.
  // Compared with what was booked, not with the arriving document: a file
  // nobody read has no amount to check.
  const [booked] = await tx
    .select({ expense: expenses, countryCode: organisations.countryCode })
    .from(expenses)
    .innerJoin(organisations, eq(organisations.id, expenses.orgId))
    .where(and(eq(expenses.id, id), eq(expenses.orgId, orgId)));
  const same =
    !!booked &&
    valueDifferences(
      diffIdentities(
        identityOfExpense(booked.expense, booked.countryCode),
        identityOfRow(waiting),
      ),
    ).length === 0;
  if (!same || !bookedVatAgrees(waiting, booked.expense)) return id;
  const linked =
    (await claimRow(tx, orgId, waitingId)) &&
    (await linkDocumentToExpense(
      tx,
      orgId,
      waiting,
      id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    ));
  return linked ? id : null;
}

/**
 * The expense an earlier call of this same document made under this key. The
 * key is shared by UID siblings, so a record that is not linked to the found
 * expense is not a retry: reconcile decides (link, or review on another amount).
 */
export async function findReplay(
  orgId: string,
  key: string,
  identity: DocumentIdentity,
  resolve: ApplyOptions["resolve"],
): Promise<string | null> {
  // A link to an expense is a person's choice to attach, not a retry.
  if (resolve?.kind === "link" && resolve.target.type === "expense") {
    return null;
  }
  const [found] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(eq(expenses.orgId, orgId), eq(expenses.importIdempotencyKey, key)),
    );
  if (!found) return null;
  if (!identity.rowId) return found.id;
  const [row] = await db
    .select({ matchedExpenseId: inboundDocuments.matchedExpenseId })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, identity.rowId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
  return row?.matchedExpenseId === found.id ? found.id : null;
}

/** A person's link target must be one that was offered, and still exist. */
async function targetOffered(
  orgId: string,
  target: Target,
  expect: Decision | undefined,
): Promise<boolean> {
  if (
    expect?.kind === "review" &&
    !expect.candidates.some((c) => keyOf(c) === keyOf(target))
  ) {
    return false;
  }
  return targetExists(orgId, target);
}

async function applyLocked(
  orgId: string,
  doc: ReconciledDoc,
  options: ApplyOptions,
): Promise<ApplyResult> {
  const { expect, resolve, idempotencyKey } = options;

  const replayed = await findReplay(
    orgId,
    idempotencyKey,
    doc.identity,
    resolve,
  );
  if (replayed) return { kind: "created", id: replayed, replayed: true };

  let now: Decision | undefined;
  if (expect || !resolve) {
    now = await reconcileDocument(orgId, doc.identity, options.reconcile);
    if (expect && !sameDecision(expect, now)) {
      return { kind: "changed", decision: now };
    }
  }
  const choice = resolve ?? now;
  if (!choice) throw new Error("No decision");
  if (choice.kind === "review") return { kind: "review", decision: choice };

  const changed = async (): Promise<ApplyResult> => ({
    kind: "changed",
    decision:
      now ?? (await reconcileDocument(orgId, doc.identity, options.reconcile)),
  });
  /** Null: the row or expense was gone. A failure rolled the write back. */
  const finish = async (
    written: string | WriteFailure | null,
    kind: "created" | "linked",
    candidates: Target[],
  ): Promise<ApplyResult> => {
    if (typeof written === "string") return { kind, id: written };
    if (written === null || written.failed === "lost") return changed();
    // The expense the failure names is a candidate only when it is in this org.
    const first = candidates[0];
    const id =
      written.expenseId ?? (first?.type === "expense" ? first.id : undefined);
    const differences = await differencesAgainst(orgId, id, doc.identity);
    return {
      kind: "review",
      decision: {
        kind: "review",
        reason: "values_differ",
        candidates: id && differences ? [{ type: "expense", id }] : candidates,
        differences: differences ?? [],
      },
    };
  };

  if (choice.kind === "new") {
    return finish(
      await writeInTx((tx) => doc.insert(tx, idempotencyKey)),
      "created",
      [],
    );
  }

  const { target } = choice;
  if (target.type !== "expense" && target.type !== "source") {
    throw new Error(`A ${target.type} target is not written here`);
  }
  if (resolve && !(await targetOffered(orgId, target, expect))) {
    return changed();
  }
  if (target.type === "source") {
    return finish(
      await writeInTx((tx) =>
        insertAndLinkWaiting(tx, orgId, doc, idempotencyKey, target.id),
      ),
      "created",
      [target],
    );
  }
  if (!doc.link && options.fill?.categoryId) {
    await assertExpenseCategoryInOrg(db, options.fill.categoryId, orgId);
  }
  return finish(
    await writeInTx((tx) =>
      doc.link
        ? doc.link(tx, target.id)
        : fillExpense(tx, orgId, target.id, options.fill),
    ),
    "linked",
    [target],
  );
}

/**
 * The one write path of a document that arrives: it takes the organisation's
 * turn (`withOrgLock`), then, in order:
 * 1. an expense already made under `idempotencyKey` is returned as `created`
 *    with `replayed`, and nothing else happens, when this document is already
 *    linked to it (or has no stored record). Not for a link to an expense, nor
 *    for a UID sibling that shares the key: it goes on to the decision, which
 *    links it or reviews it. A doc without `rowId` must pass a key unique to
 *    that document, because its replay is by key alone;
 * 2. with `expect`, or without `resolve`, the decision is made again; when it
 *    is not the same as `expect` (`sameDecision`) nothing is written and the
 *    result is `changed`;
 * 3. a review is returned, never written;
 * 4. a new document is inserted by `doc.insert`; a link to an expense goes
 *    through `doc.link`, or fills only the empty `fill` fields; a link to a
 *    waiting record inserts the expense and links that record to it, in one
 *    transaction, when the values and VAT agree (else the expense stands alone);
 * 5. a hook returning `{ failed }` rolls the transaction back: `lost` is
 *    `changed`, `amount_differs` is a `values_differ` review.
 *
 * Never submits anything to a tax system. Every query is scoped to `orgId`.
 * Await nested calls one at a time.
 */
export function applyReconciled(
  orgId: string,
  doc: ReconciledDoc,
  options: ApplyOptions,
): Promise<ApplyResult> {
  return withOrgLock(orgId, () => applyLocked(orgId, doc, options));
}
