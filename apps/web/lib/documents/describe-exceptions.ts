import { filePayments, mergePayments } from "./payment-doubt";
import { and, eq, inArray } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  type Document,
  type Expense,
  type InboundDocument,
  type Payment,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { typedPaymentAMergeVoids } from "@/lib/books";
import { isSupportedCurrency } from "@/lib/currency";
import { billAmounts } from "./bill-source";
import { sourceChecker } from "./source-checker";
import { cardTarget, matchedTargetOf, type CardTarget } from "./card-target";
import { cardFactsOf, pageButtons, type CardButton } from "./card-actions";
import type { Difference } from "./reconcile-types";
import { failedBuildReason } from "./failed-build-reason";
import type { NotDraftableReason } from "./draft-source-record";
import { canBecomeExpense } from "./expense-source";
import type { ExceptionGroup } from "./group-exceptions";
import { withCurrentExpense, withSourceSign } from "./card-amounts";
import type { AfterLink } from "./missing-vat";
import type { SourceChange } from "./source-overwrite";
import { isTransmittedPurchase } from "./purchase";
import { describeDocuments, loadDocumentRows } from "./describe-documents";
import { readStateOf, type ReadState } from "./read-state";
import { signedAmount } from "./signed-amount";
import {
  SOURCE_RECORD_KIND,
  type ExceptionRow,
  type FlagDetail,
  type SourceReviewReason,
} from "./types";

/**
 * What the cards say about an amount mismatch. A stored review reason wins;
 * an issued record never gets expense copy.
 */
type MismatchReason =
  | SourceReviewReason
  | "amounts"
  | "no_expense_vat"
  | "no_expense_amount"
  | "no_amount"
  | "cancelled";

export type ExceptionView = ExceptionRow & {
  number: string | null;
  counterparty: string | null;
  amount: string | null;
  currency: string | null;
  documentCurrency: string | null;
  fileName: string | null;
  recordKind: string | null;
  /** Source rows only: why "Create expense" is not offered. */
  draftBlockedBy: NotDraftableReason | null;
  /** Source rows only: how far reading an unread mail file got. */
  readState: ReadState | null;
  recordSource: string | null;
  reviewReason: SourceReviewReason | null;
  /**
   * What the record is linked to: the flag's own targets, else what its source
   * row is matched to now.
   */
  target: CardTarget;
  reason: MismatchReason;
  /** The buttons this card shows; none when `card-actions.ts` refuses the card. */
  buttons: CardButton[];
  /** `suggested_match`: the older expense, as labels; null when not in the org. */
  related: RelatedLabel | null;
  /** `several`: the documents that fit; ones not in the org are left out. */
  candidates: CandidateLabel[];
  /** Documents that fit but were not kept on the flag (it stores a few). */
  candidatesCut: number;
  /**
   * What "Use myDATA values" would change; null when the button is not offered
   * (see `prepareSourceOverwrite`).
   */
  sourceChange: SourceChange | null;
  /** `payment_doubted`: the payment "Undo" takes back. */
  undo: { paymentId: string; documentId: string } | null;
};

type RelatedLabel = Partial<Omit<CandidateLabel, "differences">> & {
  /** Who it is owed to: what names it when it has no number. */
  counterparty?: string | null;
  /** The words that paid the newer bill, when merging would move that payment. */
  quote?: string;
  /** The two typed payments of which merging voids one. */
  payments?: MergedPayments;
};

type CandidateLabel = {
  number: string | null;
  day: string | null;
  amount: string | null;
  currency: string | null;
  differences: Difference[];
};

type Described = Partial<Omit<ExceptionView, keyof ExceptionRow>> & {
  day?: string | null;
};

const unique = (ids: (string | null)[]) => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

type ParkReason = typeof import("@/lib/country").creditParkReason;

function blockedBy(
  doc: InboundDocument,
  readState: ReadState | null,
  parkReason: ParkReason,
  isPurchase: boolean,
): NotDraftableReason | null {
  if (doc.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    const why = parkReason(doc);
    return why ? `credit_${why}` : (failedBuildReason(doc) ?? "credit_note");
  }
  const failed = failedBuildReason(doc);
  if (failed) return failed;
  if (!canBecomeExpense(doc.source) && !isPurchase) return "issued";
  if (!doc.amount || !doc.issueDate) {
    // A mail file nobody read can still become an expense by hand.
    if (doc.source !== INBOUND_DOCUMENT_SOURCE.MAILBOX) return "incomplete";
    return readState === "reading" ? "reading" : null;
  }
  if (doc.currency && !isSupportedCurrency(doc.currency.toUpperCase())) {
    return "currency";
  }
  return null;
}

async function loadByIds(orgId: string, rows: ExceptionRow[]) {
  const ids = (pick: (r: ExceptionRow) => string | null) =>
    unique(rows.map(pick));
  const candidateIds = (type: "expense" | "invoice" | "credit_note") =>
    rows.flatMap((r) =>
      (r.flagDetail?.candidates ?? [])
        .filter((c) => c.type === type)
        .map((c) => c.id),
    );
  const docIds = ids((r) => r.inboundDocumentId);
  const docRows = docIds.length
    ? await db
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            inArray(inboundDocuments.id, docIds),
          ),
        )
    : [];
  // A source row's own links are loaded too, so a card shows them only when they are in this org.
  const expenseIds = unique([
    ...rows.map((r) => r.expenseId),
    ...rows.map((r) => r.relatedExpenseId),
    ...docRows.map((d) => d.matchedExpenseId),
    ...candidateIds("expense"),
  ]);
  const expenseRows = expenseIds.length
    ? await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)))
    : [];
  // Ids of `document` rows share the slots with expense ids; ids never collide.
  const documentRows = await loadDocumentRows(
    db,
    orgId,
    unique([
      ...expenseIds,
      ...ids((r) => r.invoiceId),
      ...ids((r) => r.creditNoteId),
      ...candidateIds("invoice"),
      ...candidateIds("credit_note"),
      ...docRows.map((d) => d.documentId),
    ]),
  );
  return [expenseRows, docRows, documentRows] as const;
}

/**
 * Adds number, counterparty and amount to exception rows. Batched queries,
 * each scoped to `orgId`; a document not in the org gets no details.
 */
export async function describeExceptions(
  orgId: string,
  rows: ExceptionRow[],
  afterLink?: AfterLink,
): Promise<ExceptionView[]> {
  const [expenseRows, docRows, documentRows] = await loadByIds(orgId, rows);

  const byExpense = new Map<string, Described>(
    expenseRows.map((e) => [
      e.id,
      {
        number: e.supplierInvoiceNumber || e.expenseNumber,
        counterparty: e.contactName,
        amount: e.total,
        currency: e.currencyCode,
        day: e.expenseDate,
      },
    ]),
  );
  const byInvoice = new Map<string, Described>();
  const byCreditNote = new Map<string, Described>();
  describeDocuments(documentRows, { byExpense, byInvoice, byCreditNote });
  // Loaded on demand: lib/country imports this module back.
  const parkReason: ParkReason = docRows.some(
    (d) => d.kind === SOURCE_RECORD_KIND.CREDIT_NOTE,
  )
    ? (await import("@/lib/country")).creditParkReason
    : () => null;
  const suppliers = new Set(
    docRows.filter(isTransmittedPurchase).map((d) => d.id),
  );
  const byDoc = new Map<string, Described>(
    docRows.map((d) => [
      d.id,
      {
        number: d.documentNumber,
        counterparty: d.counterpartyName,
        amount: signedAmount(d.kind, d.amount),
        currency: d.currency,
        fileName: d.fileName,
        recordKind: d.kind,
        draftBlockedBy: d.reviewReason
          ? "source_review"
          : blockedBy(
              d,
              readStateOf(d, new Date()),
              parkReason,
              suppliers.has(d.id),
            ),
        reviewReason: d.reviewReason as SourceReviewReason | null,
        readState: readStateOf(d, new Date()),
        recordSource: d.source,
      },
    ]),
  );

  const expenseById = new Map(expenseRows.map((e) => [e.id, e]));
  const docById = new Map(docRows.map((d) => [d.id, d]));
  const kindOf = new Map(documentRows.map((d) => [d.id, d.kind]));
  const matchedOf = (id: string | null) => {
    const doc = id ? docById.get(id) : undefined;
    return matchedTargetOf(doc, kindOf.get(doc?.documentId ?? ""));
  };
  const billById = new Map(
    documentRows
      .filter((d) => d.direction === "purchase")
      .map((d) => [d.id, d]),
  );
  const sourceChange = sourceChecker(
    expenseById,
    billById,
    docById,
    suppliers,
    afterLink,
  );

  const views = rows.map((row) =>
    withDetails(
      row,
      { byExpense, byInvoice, byCreditNote, byDoc },
      {
        matchedOf,
        sourceChange,
        currentExpense: (id) => {
          const bill = id ? billById.get(id) : undefined;
          if (bill) return billAmounts(bill);
          return id ? expenseById.get(id) : undefined;
        },
        directionOf: (id) =>
          id && docById.get(id)?.direction === "sale" ? "sale" : "purchase",
        isIssued: (id) => {
          const doc = id ? docById.get(id) : undefined;
          return (
            !!doc && !canBecomeExpense(doc.source) && !suppliers.has(doc.id)
          );
        },
      },
    ),
  );
  return withUndo(orgId, await withMovingQuotes(orgId, views));
}

function targetOf(
  row: ExceptionRow,
  matched: CardTarget,
  loaded: {
    byExpense: Map<string, unknown>;
    byInvoice: Map<string, unknown>;
    byCreditNote: Map<string, unknown>;
  },
): CardTarget {
  return cardTarget(row, matched, {
    expense: (id) => loaded.byExpense.has(id),
    invoice: (id) => loaded.byInvoice.has(id),
    creditNote: (id) => loaded.byCreditNote.has(id),
  });
}

function reasonOf(
  row: ExceptionRow,
  reviewReason: SourceReviewReason | null,
  issued: boolean,
): MismatchReason {
  if (reviewReason) return reviewReason;
  if (row.flagDetail?.cancelled) return "cancelled";
  const owned = !!(row.expenseId || row.invoiceId);
  if (issued && !owned) return "no_amount";
  if (owned) return "amounts";
  return row.flagDetail?.documentVat ? "no_expense_vat" : "no_expense_amount";
}

function labelCandidates(
  row: ExceptionRow,
  byId: {
    byExpense: Map<string, Described>;
    byInvoice: Map<string, Described>;
    byCreditNote: Map<string, Described>;
  },
): CandidateLabel[] {
  return (row.flagDetail?.candidates ?? []).flatMap((c) => {
    const found = (
      c.type === "expense"
        ? byId.byExpense
        : c.type === "invoice"
          ? byId.byInvoice
          : byId.byCreditNote
    ).get(c.id);
    return found
      ? [
          {
            number: found.number ?? null,
            day: found.day ?? null,
            amount: found.amount ?? null,
            currency: found.currency ?? null,
            differences: c.differences,
          },
        ]
      : [];
  });
}

function relatedLabel(
  row: ExceptionRow,
  byExpense: Map<string, Described>,
): RelatedLabel | null {
  return byExpense.get(row.relatedExpenseId ?? "") ?? null;
}

function candidatesCutOf(row: ExceptionRow): number {
  const detail = row.flagDetail;
  return Math.max(
    0,
    (detail?.candidateCount ?? 0) - (detail?.candidates?.length ?? 0),
  );
}

/**
 * A possible duplicate that names nobody is named on its card too: the card may
 * describe the older expense, so the record is asked.
 */
const namelessDuplicate = (row: ExceptionRow, doc: Described | undefined) =>
  row.flagKind === DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE &&
  doc?.draftBlockedBy === "supplier_required"
    ? { draftBlockedBy: doc.draftBlockedBy }
    : {};

function withDetails(
  row: ExceptionRow,
  byId: {
    byExpense: Map<string, Described>;
    byInvoice: Map<string, Described>;
    byCreditNote: Map<string, Described>;
    byDoc: Map<string, Described>;
  },
  ctx: {
    matchedOf: (docId: string | null) => CardTarget;
    sourceChange: (row: ExceptionRow) => SourceChange | null;
    isIssued: (docId: string | null) => boolean;
    directionOf: (docId: string | null) => "purchase" | "sale";
    /** The expense's total and VAT as they are now, not when the flag was raised. */
    currentExpense: (
      expenseId: string | null,
    ) => { total: string; taxAmount: string } | undefined;
  },
): ExceptionView {
  const { byExpense, byInvoice, byCreditNote, byDoc } = byId;
  const doc = row.inboundDocumentId
    ? byDoc.get(row.inboundDocumentId)
    : undefined;
  const own =
    (row.expenseId && byExpense.get(row.expenseId)) ||
    (row.invoiceId && byInvoice.get(row.invoiceId)) ||
    (row.creditNoteId && byCreditNote.get(row.creditNoteId)) ||
    (row.inboundDocumentId && byDoc.get(row.inboundDocumentId)) ||
    {};
  const reviewReason = own.reviewReason ?? doc?.reviewReason ?? null;
  const target = targetOf(row, ctx.matchedOf(row.inboundDocumentId), byId);
  const sourceChange = ctx.sourceChange(row);
  return {
    ...row,
    number: null,
    counterparty: null,
    amount: null,
    currency: null,
    documentCurrency: doc?.currency ?? null,
    fileName: null,
    recordKind: null,
    draftBlockedBy: null,
    readState: doc?.readState ?? null,
    recordSource: doc?.recordSource ?? null,
    reviewReason,
    target,
    undo: null,
    buttons: buttonsOf(row, {
      direction: ctx.directionOf(row.inboundDocumentId),
      target,
      canUseSource: sourceChange !== null,
    }),
    ...own,
    ...namelessDuplicate(row, doc),
    flagDetail: withSourceSign(
      withCurrentExpense(row.flagDetail, ctx.currentExpense(row.expenseId)),
      doc?.recordKind,
    ),
    related: relatedLabel(row, byExpense),
    candidates: labelCandidates(row, byId),
    candidatesCut: candidatesCutOf(row),
    reason: reasonOf(row, reviewReason, ctx.isIssued(row.inboundDocumentId)),
    sourceChange,
  };
}

const paymentShown = (p: Payment) => ({
  id: p.id,
  amount: p.amount,
  currency: p.currencyCode,
  day: p.paidOn,
  meansCode: p.meansCode,
});

const mergedPayments = (lost: { stays: Payment; goes: Payment }) => ({
  stays: paymentShown(lost.stays),
  goes: paymentShown(lost.goes),
});

type MergedPayments = ReturnType<typeof mergedPayments>;

/** Adds to a "Same document?" card the quote of the payment it would move. */
async function withMovingQuotes(
  orgId: string,
  views: ExceptionView[],
): Promise<ExceptionView[]> {
  const pairs = views.flatMap((v) =>
    v.flagKind === "suggested_match" && v.expenseId && v.relatedExpenseId
      ? [{ newerId: v.expenseId, olderId: v.relatedExpenseId }]
      : [],
  );
  const { quotes, bothTyped } = await mergePayments(db, orgId, pairs);
  const voided = new Map<string, MergedPayments>();
  for (const { newerId, olderId } of bothTyped) {
    const lost = await typedPaymentAMergeVoids(db, orgId, olderId, newerId);
    if (lost) voided.set(newerId, mergedPayments(lost));
  }
  return views.map((v) => {
    const quote = quotes.get(v.expenseId ?? "");
    const payments = voided.get(v.expenseId ?? "");
    if (!v.related || (!quote && !payments)) return v;
    return { ...v, related: { ...v.related, quote, payments } };
  });
}

/** The card's buttons, judged on the checked target, never the raw flag ids. */
function buttonsOf(
  row: ExceptionRow,
  card: Parameters<typeof cardFactsOf>[1],
): CardButton[] {
  if (row.kind !== "open_flag") return [];
  return pageButtons(
    cardFactsOf(
      {
        kind: row.flagKind,
        reason: row.flagDetail?.reason ?? null,
        expenseId: row.expenseId,
      },
      card,
    ),
  );
}

/**
 * Describes the rows of grouped exceptions in one pass, so only the shown rows
 * cost a query.
 */
export async function describeGroups(
  orgId: string,
  groups: ExceptionGroup<ExceptionRow>[],
  afterLink?: AfterLink,
): Promise<ExceptionGroup<ExceptionView>[]> {
  const described = await describeExceptions(
    orgId,
    groups.flatMap((g) => g.rows),
    afterLink,
  );
  let start = 0;
  return groups.map((group) => {
    const rows = described.slice(start, start + group.rows.length);
    start += group.rows.length;
    return { ...group, rows };
  });
}

/** The payment a doubted card can take back. */
async function withUndo(
  orgId: string,
  views: ExceptionView[],
): Promise<ExceptionView[]> {
  const doubted = (v: ExceptionView) => v.flagKind === "payment_doubted";
  const paid = await filePayments(
    db,
    orgId,
    views.filter(doubted).flatMap((v) => v.target.expenseId ?? []),
  );
  return views.map((v) => {
    const documentId = v.target.expenseId;
    const paymentId = documentId && paid.get(documentId);
    return doubted(v) && paymentId
      ? { ...v, undo: { paymentId, documentId } }
      : v;
  });
}
