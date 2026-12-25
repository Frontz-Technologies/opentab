import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import {
  documents,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  Money,
  openBalanceSql,
  recordPayment,
  updateDocumentHeader,
  type HeaderChanges,
  type Kind,
} from "@/lib/books";
import { lockExpense, nextVersion } from "@/lib/expenses";
import { assertExpenseCategoryInOrg } from "@/lib/security";
import {
  billReplay,
  identityOfBill,
  isBill,
  liveBillIds,
} from "./bill-candidates";
import { bookedVatAgrees } from "./booked-vat";
import { claimRow, expenseHeldBy, inOneTransaction, openFlagOn } from "./claim";
import { diffIdentities, valueDifferences } from "./differences";
import { identityOfExpense, identityOfRow } from "./identity";
import { linkDocumentToExpense, lockBill, type Tx } from "./link";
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

export interface ReconciledDoc {
  entity: "expense";
  identity: DocumentIdentity;
  /** Insert in tx under key, no FX or network; a failure rolls the tx back. */
  insert(tx: Tx, idempotencyKey: string): Promise<string | WriteFailure>;
  /** Attach to an existing expense in tx. Absent: only empty fields of `fill` are set. */
  link?(tx: Tx, expenseId: string): Promise<string | WriteFailure>;
}

export interface ApplyOptions {
  /** The decision a person saw; when it moved, nothing is written (`changed`). */
  expect?: Decision;
  /** The person's choice, applied without deciding again (after checking `expect`). */
  resolve?: { kind: "new" } | { kind: "link"; target: Target };
  idempotencyKey: string;
  fill?: { categoryId?: string; description?: string; paymentDate?: string };
  reconcile?: ReconcileOptions;
  /** The kinds whose rows live in `document`; defaults to `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
}

export type ApplyResult =
  | { kind: "created" | "linked"; id: string; replayed?: true }
  | { kind: "review"; decision: Extract<Decision, { kind: "review" }> }
  | { kind: "changed"; decision: Decision };

/** Runs `work` in one transaction; a failure or a null rolls it back. */
async function writeInTx(
  db: Db,
  work: (tx: Tx) => Promise<string | WriteFailure | null>,
): Promise<string | WriteFailure | null> {
  let outcome: string | WriteFailure | null = null;
  await inOneTransaction(db, async (tx) => {
    outcome = await work(tx);
    return typeof outcome === "string" ? outcome : null;
  });
  return outcome;
}

/** The open balance of a document: payable less payments and issued credits, never below zero. */
async function openOf(tx: Tx, orgId: string, id: string): Promise<string> {
  const [row] = await tx
    .select({ open: sql<string>`${openBalanceSql("document")}` })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
  return row?.open ?? "0.00";
}

/**
 * The bill's twin of `fillExpense`: only empty fields are set, through the
 * books' header writer and `recordPayment`, which refuse a closed period.
 */
async function fillBill(
  tx: Tx,
  orgId: string,
  billId: string,
  fill: ApplyOptions["fill"],
): Promise<string | null> {
  const bill = await lockBill(tx, orgId, billId);
  if (!bill) return null;
  const changes: HeaderChanges = {};
  if (fill?.categoryId && !bill.categoryId)
    changes.categoryId = fill.categoryId;
  if (fill?.description && !bill.notes) changes.notes = fill.description;
  if (Object.keys(changes).length > 0) {
    await updateDocumentHeader(tx, { orgId, documentId: billId, changes });
  }
  // Pays what is open (after payments and credits), never the whole total;
  // a payment the books refuse fails the fill, rolled back and thrown.
  const open =
    fill?.paymentDate &&
    bill.kind === "bill" &&
    (await openOf(tx, orgId, billId));
  if (fill?.paymentDate && open && new Money(open).gt(0)) {
    await recordPayment(tx, {
      orgId,
      direction: "out",
      paidOn: fill.paymentDate,
      amount: open,
      currencyCode: bill.currencyCode,
      exchangeRate: bill.exchangeRate,
      allocations: [{ documentId: billId, amount: open }],
    });
  }
  return billId;
}

async function fillExpense(
  tx: Tx,
  orgId: string,
  expenseId: string,
  fill: ApplyOptions["fill"],
  kinds?: readonly Kind[],
): Promise<string | null> {
  if (await isBill(tx, orgId, expenseId, kinds)) {
    return fillBill(tx, orgId, expenseId, fill);
  }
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
 * document. Null when it is not in this org.
 */
async function differencesAgainst(
  db: Db,
  orgId: string,
  expenseId: string | undefined,
  identity: DocumentIdentity,
  kinds?: readonly Kind[],
): Promise<Difference[] | null> {
  if (!expenseId) return null;
  if (await isBill(db, orgId, expenseId, kinds)) {
    const [bill] = await db
      .select({ bill: documents, countryCode: organisations.countryCode })
      .from(documents)
      .innerJoin(organisations, eq(organisations.id, documents.orgId))
      .where(and(eq(documents.id, expenseId), eq(documents.orgId, orgId)));
    return bill
      ? valueDifferences(
          diffIdentities(identityOfBill(bill.bill, bill.countryCode), identity),
        )
      : null;
  }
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

async function targetExists(
  db: Db,
  orgId: string,
  target: Target,
  kinds?: readonly Kind[],
): Promise<boolean> {
  if (target.type === "expense") {
    if (await isBill(db, orgId, target.id, kinds)) {
      return (await liveBillIds(db, orgId, [target.id])).has(target.id);
    }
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
          notExists(openFlagOn(db, orgId)),
        ),
      );
    return !!r;
  }
  throw new Error(`A ${target.type} target is not written here`);
}

/**
 * Writes the new expense and links the waiting record to it when values and VAT
 * agree; otherwise the expense stands alone. Lock order: the expense the key
 * already holds, then both rows in id order, so two arrivals of one pair cannot
 * wait on each other. Null when the waiting record is gone or taken.
 */
async function insertAndLinkWaiting(
  tx: Tx,
  orgId: string,
  doc: ReconciledDoc,
  key: string,
  waitingId: string,
): Promise<string | WriteFailure | null> {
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
  // A waiting record with other values or VAT stays waiting; its own turn links
  // it or raises a card. Compared with what was booked: a file nobody read has no amount to check.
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
 * key is shared by UID siblings, so an unlinked record is not a retry.
 */
export async function findReplay(
  db: Db,
  orgId: string,
  key: string,
  identity: DocumentIdentity,
  resolve: ApplyOptions["resolve"],
  kinds?: readonly Kind[],
): Promise<string | null> {
  // A link to an expense is a person's choice, not a retry.
  if (resolve?.kind === "link" && resolve.target.type === "expense") {
    return null;
  }
  const [found] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(eq(expenses.orgId, orgId), eq(expenses.importIdempotencyKey, key)),
    );
  if (!found) return billReplay(db, orgId, key, identity, kinds);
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

async function targetOffered(
  db: Db,
  orgId: string,
  target: Target,
  expect: Decision | undefined,
  kinds?: readonly Kind[],
): Promise<boolean> {
  if (
    expect?.kind === "review" &&
    !expect.candidates.some((c) => keyOf(c) === keyOf(target))
  ) {
    return false;
  }
  return targetExists(db, orgId, target, kinds);
}

async function applyLocked(
  db: Db,
  orgId: string,
  doc: ReconciledDoc,
  options: ApplyOptions,
): Promise<ApplyResult> {
  const { expect, resolve, idempotencyKey } = options;
  const reconcile = {
    ...options.reconcile,
    documentKinds: options.documentKinds,
  };

  const replayed = await findReplay(
    db,
    orgId,
    idempotencyKey,
    doc.identity,
    resolve,
    options.documentKinds,
  );
  if (replayed) return { kind: "created", id: replayed, replayed: true };

  let now: Decision | undefined;
  if (expect || !resolve) {
    now = await reconcileDocument(db, orgId, doc.identity, reconcile);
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
      now ?? (await reconcileDocument(db, orgId, doc.identity, reconcile)),
  });
  const finish = async (
    written: string | WriteFailure | null,
    kind: "created" | "linked",
    candidates: Target[],
  ): Promise<ApplyResult> => {
    if (typeof written === "string") return { kind, id: written };
    if (written === null || written.failed === "lost") return changed();
    const first = candidates[0];
    const id =
      written.expenseId ?? (first?.type === "expense" ? first.id : undefined);
    const differences = await differencesAgainst(
      db,
      orgId,
      id,
      doc.identity,
      options.documentKinds,
    );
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
      await writeInTx(db, (tx) => doc.insert(tx, idempotencyKey)),
      "created",
      [],
    );
  }

  const { target } = choice;
  if (target.type !== "expense" && target.type !== "source") {
    throw new Error(`A ${target.type} target is not written here`);
  }
  if (
    resolve &&
    !(await targetOffered(db, orgId, target, expect, options.documentKinds))
  ) {
    return changed();
  }
  if (target.type === "source") {
    return finish(
      await writeInTx(db, (tx) =>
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
    await writeInTx(db, (tx) =>
      doc.link
        ? doc.link(tx, target.id)
        : fillExpense(
            tx,
            orgId,
            target.id,
            options.fill,
            options.documentKinds,
          ),
    ),
    "linked",
    [target],
  );
}

/**
 * The one write path of a document that arrives, in the organisation's turn
 * (`withOrgLock`):
 * 1. An expense already made under `idempotencyKey` is returned as `created`
 *    with `replayed` when the document is already linked to it (or has no
 *    stored record). Not for a link to an expense or a UID sibling sharing the
 *    key. A doc without `rowId` needs a key unique to it: replay is by key alone.
 * 2. With `expect`, or without `resolve`, the decision is made again; if it
 *    differs from `expect` nothing is written and the result is `changed`.
 * 3. A review is returned, never written.
 * 4. A new document goes through `doc.insert`; a link to an expense through
 *    `doc.link` or the empty `fill` fields; a link to a waiting record inserts
 *    the expense and links it, in one transaction, when values and VAT agree.
 * 5. A hook returning `{ failed }` rolls back: `lost` is `changed`,
 *    `amount_differs` is a `values_differ` review.
 *
 * Never submits anything to a tax system. Await nested calls one at a time.
 * Not inside an open scope: the organisation's turn goes outside, scopes inside.
 */
export function applyReconciled(
  db: Db,
  orgId: string,
  doc: ReconciledDoc,
  options: ApplyOptions,
): Promise<ApplyResult> {
  return withOrgLock(orgId, () => applyLocked(db, orgId, doc, options));
}
