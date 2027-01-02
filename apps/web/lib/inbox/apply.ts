import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import { lockPeriods } from "@/lib/books";
import { sourceContactId } from "@/lib/contacts";
import {
  documents,
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  organisations,
  type InboxItem,
  type InboxItemLinkMethod,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { billReplay, identityOfBill, liveBillIds } from "./bill-candidates";
import { billHeldBy } from "./bill-draft";
import { bookedVatAgrees } from "./booked-vat";
import {
  claimAndFill,
  claimRow,
  inOneTransaction,
  insertKeyedDraft,
  openFlagOn,
  type ClaimOptions,
} from "./claim";
import { diffIdentities, valueDifferences } from "./differences";
import type { DraftPlan } from "./draft-expense";
import { identityOfRow } from "./identity";
import { linkDocumentToBill, lockBill, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import type { Decision, Target, WriteFailure } from "./reconcile-types";
import { raiseSuggestion } from "./suggest";

export interface WriteRequest {
  choice: { kind: "new" } | { kind: "link"; target: Target };
  method: InboxItemLinkMethod;
  /** Needed when the choice makes a new expense. */
  plan: DraftPlan | null;
  claim: ClaimOptions;
  afterLink?: AfterLink;
  /** The saved total of a file nobody read; only the "Create expense" button. */
  amount?: string | null;
  key: string;
  /** The older expense a new draft may be: its card is raised in the booking's transaction. */
  suggestion?: { documentId: string };
}

export type WriteResult =
  | { kind: "created" | "linked"; id: string; replayed?: true }
  | { kind: "review"; decision: Extract<Decision, { kind: "review" }> }
  | { kind: "changed" };

/** The plan with its supplier's contact: the period lock, then the tax-ID lock. */
async function withSupplier(
  tx: Tx,
  orgId: string,
  plan: DraftPlan,
): Promise<DraftPlan> {
  if (!plan.supplier) return plan;
  await lockPeriods(tx, orgId, "shared");
  const contactId = await sourceContactId(tx, orgId, "supplier", plan.supplier);
  const document = { ...plan.bill.document, contactId };
  return { ...plan, bill: { ...plan.bill, document } };
}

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

/** The identity and VAT of a bill of the org; null when it is not there. */
async function bookedOf(db: Db, orgId: string, id: string) {
  const [bill] = await db
    .select({ row: documents, countryCode: organisations.countryCode })
    .from(documents)
    .innerJoin(organisations, eq(organisations.id, documents.orgId))
    .where(and(eq(documents.id, id), eq(documents.orgId, orgId)));
  return bill
    ? {
        identity: identityOfBill(bill.row, bill.countryCode),
        taxAmount: bill.row.vatTotal,
      }
    : null;
}

async function targetExists(
  db: Db,
  orgId: string,
  target: Target,
): Promise<boolean> {
  if (target.type === "purchase") {
    return (await liveBillIds(db, orgId, [target.id])).has(target.id);
  }
  if (target.type === "source") {
    const [r] = await db
      .select({ id: inboxItems.id })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.id, target.id),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
          notExists(openFlagOn(db, orgId)),
        ),
      );
    return !!r;
  }
  throw new Error(`A ${target.type} target is not written here`);
}

/**
 * Books the new expense, then links the waiting record if values and VAT agree.
 * Locks the key's expense, then both rows in id order, so pairs cannot deadlock.
 */
async function insertAndLinkWaiting(
  tx: Tx,
  orgId: string,
  row: InboxItem,
  insert: (tx: Tx) => Promise<string | WriteFailure>,
  key: string,
  waitingId: string,
): Promise<string | WriteFailure | null> {
  await lockPeriods(tx, orgId, "shared");
  const bill = await billHeldBy(tx, orgId, key);
  if (bill) await lockBill(tx, orgId, bill.id);
  await tx
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        inArray(inboxItems.id, [row.id, waitingId]),
      ),
    )
    .orderBy(asc(inboxItems.id))
    .for("update");
  const [waiting] = await tx
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.id, waitingId), eq(inboxItems.orgId, orgId)));
  if (!waiting) return null;
  const id = await insert(tx);
  if (typeof id !== "string") return id;
  // Else it stays waiting for its own turn. Compared with what was booked,
  // as a file nobody read has no amount to check.
  const booked = await bookedOf(tx, orgId, id);
  const same =
    !!booked &&
    valueDifferences(diffIdentities(booked.identity, identityOfRow(waiting)))
      .length === 0;
  if (!same || !bookedVatAgrees(waiting, booked)) return id;
  const linked =
    (await claimRow(tx, orgId, waitingId)) &&
    (await linkDocumentToBill(
      tx,
      orgId,
      waiting,
      id,
      INBOX_ITEM_LINK_METHOD.NEW,
    ));
  return linked ? id : null;
}

/**
 * The one write of a stored purchase row; the caller holds the organisation's turn.
 * A retry answers `replayed`; a draft whose key already holds a bill reports `linked`.
 */
export async function writeRow(
  db: Db,
  orgId: string,
  row: InboxItem,
  req: WriteRequest,
): Promise<WriteResult> {
  const { key, method, plan, suggestion, afterLink } = req;
  const identity = identityOfRow(row);
  const target = req.choice.kind === "link" ? req.choice.target : null;
  const documentId = target?.type === "purchase" ? target.id : undefined;

  // A link to an expense is a person's choice, not a retry.
  if (!documentId) {
    const id = await billReplay(db, orgId, key, row.id);
    if (id) return { kind: "created", id, replayed: true };
  }
  if (target && !(await targetExists(db, orgId, target))) {
    return { kind: "changed" };
  }

  let reused = false;
  const insert = async (tx: Tx, planned: DraftPlan | null) => {
    if (!planned) throw new Error("A new expense needs a plan");
    const withCard: DraftPlan = suggestion
      ? {
          ...planned,
          afterInsert: async (inTx, expense) => {
            await planned.afterInsert?.(inTx, expense);
            await raiseSuggestion(
              inTx,
              orgId,
              { rowId: row.id, amount: row.amount ?? "0" },
              expense.id,
              suggestion.documentId,
            );
          },
        }
      : planned;
    return insertKeyedDraft(tx, orgId, row, withCard, key, method, {
      ...req.claim,
      afterLink,
      suggestionOf: suggestion?.documentId,
      onReuse: () => {
        reused = true;
      },
    });
  };
  const link = async (tx: Tx, id: string) => {
    const result = await claimAndFill(tx, orgId, row, id, method, {
      ...req.claim,
      afterLink,
      ...(req.amount !== undefined && { amount: req.amount }),
    });
    return result === "linked" ? id : { failed: result };
  };

  const written = await writeInTx(db, async (tx) => {
    if (documentId) return link(tx, documentId);
    // Before any document or row lock, and undone with a refused booking.
    const named = plan && (await withSupplier(tx, orgId, plan));
    return target?.type === "source"
      ? insertAndLinkWaiting(
          tx,
          orgId,
          row,
          (inTx) => insert(inTx, named),
          key,
          target.id,
        )
      : insert(tx, named);
  });
  if (typeof written === "string") {
    const kind = documentId || reused ? "linked" : "created";
    return { kind, id: written };
  }
  if (written === null || written.failed === "lost") return { kind: "changed" };

  const id = written.documentId ?? documentId;
  const booked = id ? await bookedOf(db, orgId, id) : null;
  const candidates: Target[] =
    id && booked ? [{ type: "purchase", id }] : target ? [target] : [];
  return {
    kind: "review",
    decision: {
      kind: "review",
      reason: "values_differ",
      candidates,
      differences: booked
        ? valueDifferences(diffIdentities(booked.identity, identity))
        : [],
    },
  };
}
