import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import {
  documents,
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  organisations,
  type InboxItem,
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
  method: string;
  /** Needed when the choice makes a new expense. */
  plan: DraftPlan | null;
  claim: ClaimOptions;
  afterLink?: AfterLink;
  /** The saved total of a file nobody read; only the "Create expense" button. */
  amount?: string | null;
  key: string;
  /** The older expense a new draft may be: its card is raised in the booking's transaction. */
  suggestion?: { expenseId: string };
}

export type ApplyResult =
  | { kind: "created" | "linked"; id: string; replayed?: true }
  | { kind: "review"; decision: Extract<Decision, { kind: "review" }> }
  | { kind: "changed" };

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
  if (target.type === "expense") {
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
 * The one write of a stored purchase row: a new expense under `key`, or a link.
 * The caller holds the organisation's turn. A retry of a booked row answers
 * `replayed`; a new draft whose key an earlier record holds reports `linked`.
 * A refused write leaves nothing. Never submits anything to a tax system.
 */
export async function writeRow(
  db: Db,
  orgId: string,
  row: InboxItem,
  req: WriteRequest,
): Promise<ApplyResult> {
  const { key, method, plan, suggestion, afterLink } = req;
  const identity = identityOfRow(row);
  const target = req.choice.kind === "link" ? req.choice.target : null;
  const expenseId = target?.type === "expense" ? target.id : undefined;

  // A link to an expense is a person's choice, not a retry.
  if (!expenseId) {
    const id = await billReplay(db, orgId, key, identity);
    if (id) return { kind: "created", id, replayed: true };
  }
  if (target && !(await targetExists(db, orgId, target))) {
    return { kind: "changed" };
  }

  let reused = false;
  const insert = async (tx: Tx) => {
    if (!plan) throw new Error("A new expense needs a plan");
    const withCard: DraftPlan = suggestion
      ? {
          ...plan,
          afterInsert: async (inTx, expense) => {
            await plan.afterInsert?.(inTx, expense);
            await raiseSuggestion(
              inTx,
              orgId,
              { rowId: row.id, amount: row.amount ?? "0" },
              expense.id,
              suggestion.expenseId,
            );
          },
        }
      : plan;
    return insertKeyedDraft(tx, orgId, row, withCard, key, method, {
      ...req.claim,
      afterLink,
      suggestionOf: suggestion?.expenseId,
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

  const written = await writeInTx(db, (tx) => {
    if (expenseId) return link(tx, expenseId);
    return target?.type === "source"
      ? insertAndLinkWaiting(tx, orgId, row, insert, key, target.id)
      : insert(tx);
  });
  if (typeof written === "string") {
    const kind = expenseId || reused ? "linked" : "created";
    return { kind, id: written };
  }
  if (written === null || written.failed === "lost") return { kind: "changed" };

  const id = written.expenseId ?? expenseId;
  const booked = id ? await bookedOf(db, orgId, id) : null;
  const candidates: Target[] =
    id && booked ? [{ type: "expense", id }] : target ? [target] : [];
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
