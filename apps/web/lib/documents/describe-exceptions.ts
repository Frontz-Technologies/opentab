import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  creditNotes,
  documents,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  type Expense,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import { SIGN, type Kind } from "@/lib/books";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { cardTarget, matchedTargetOf, type CardTarget } from "./card-target";
import { cardFactsOf, pageButtons, type CardButton } from "./card-actions";
import type { Difference } from "./reconcile-types";
import type { NotDraftableReason } from "./draft-source-record";
import { canBecomeExpense } from "./expense-source";
import type { ExceptionGroup } from "./group-exceptions";
import { bookedVatAgrees } from "./booked-vat";
import type { AfterLink } from "./missing-vat";
import { prepareSourceOverwrite, type SourceChange } from "./source-overwrite";
import { isTransmittedPurchase } from "./purchase";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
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
};

type RelatedLabel = Partial<Omit<CandidateLabel, "differences">>;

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
    return why ? `credit_${why}` : "credit_note";
  }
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

/**
 * The card's test for "Use myDATA values" over rows already loaded. A record
 * whose lines cannot be prepared (the country throws) gets no button.
 */
function sourceChecker(
  expenseById: Map<string, Expense>,
  docById: Map<string, InboundDocument>,
  suppliers: ReadonlySet<string>,
  afterLink?: AfterLink,
) {
  return (row: ExceptionRow): SourceChange | null => {
    const doc = row.inboundDocumentId
      ? docById.get(row.inboundDocumentId)
      : undefined;
    if (row.flagKind !== "amount_mismatch" || !doc) return null;
    const expense = row.expenseId ? expenseById.get(row.expenseId) : undefined;
    if (!expense) return null;
    let fill = null;
    try {
      fill = afterLink?.prepare?.(doc) ?? null;
    } catch {
      return null;
    }
    const overwrite = prepareSourceOverwrite({
      doc,
      isPurchase: suppliers.has(doc.id),
      expense,
      fill,
    });
    return overwrite
      ? {
          expenseTotal: expense.total,
          expenseVat: expense.taxAmount,
          recordTotal: overwrite.total,
          recordVat: overwrite.taxAmount,
        }
      : null;
  };
}

/** What a card says of a `document` row; a credit's amount is negative, as the old rows were. */
function describeDocument(d: Document): Described {
  return {
    number: d.number,
    counterparty: d.counterpartyName,
    amount: SIGN[d.kind as Kind] < 0 ? `-${d.payableTotal}` : d.payableTotal,
    currency: d.currencyCode,
    day: d.issueDate,
  };
}

async function loadByIds(
  orgId: string,
  rows: ExceptionRow[],
  documentKinds: readonly Kind[],
) {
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
  const invoiceIds = unique([
    ...rows.map((r) => r.invoiceId),
    ...docRows.map((d) => d.matchedInvoiceId),
    ...candidateIds("invoice"),
  ]);
  const creditNoteIds = unique([
    ...rows.map((r) => r.creditNoteId),
    ...docRows.map((d) => d.matchedCreditNoteId),
    ...candidateIds("credit_note"),
  ]);
  const [expenseRows, invoiceRows, creditNoteRows] = await Promise.all([
    expenseIds.length
      ? db
          .select()
          .from(expenses)
          .where(
            and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)),
          )
      : [],
    invoiceIds.length
      ? db
          .select()
          .from(invoices)
          .where(
            and(eq(invoices.orgId, orgId), inArray(invoices.id, invoiceIds)),
          )
      : [],
    creditNoteIds.length
      ? db
          .select()
          .from(creditNotes)
          .where(
            and(
              eq(creditNotes.orgId, orgId),
              inArray(creditNotes.id, creditNoteIds),
            ),
          )
      : [],
  ]);
  // Ids of `document` rows sit in the same slots as old ids; ids never collide.
  const documentIds = unique([
    ...expenseIds,
    ...invoiceIds,
    ...creditNoteIds,
    ...docRows.map((d) => d.documentId),
  ]);
  const documentRows =
    documentKinds.length > 0 && documentIds.length > 0
      ? await db
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, orgId),
              isNull(documents.deletedAt),
              inArray(documents.id, documentIds),
              inArray(documents.kind, [...documentKinds]),
            ),
          )
      : [];
  return [
    expenseRows,
    invoiceRows,
    creditNoteRows,
    docRows,
    documentRows,
  ] as const;
}

/**
 * Adds number, counterparty and amount to exception rows. Batched queries,
 * each scoped to `orgId`; a document not in the org gets no details.
 */
export async function describeExceptions(
  orgId: string,
  rows: ExceptionRow[],
  afterLink?: AfterLink,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<ExceptionView[]> {
  const [expenseRows, invoiceRows, creditNoteRows, docRows, documentRows] =
    await loadByIds(orgId, rows, documentKinds);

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
  const byInvoice = new Map<string, Described>(
    invoiceRows.map((i) => [
      i.id,
      {
        number: i.invoiceNumber,
        counterparty: i.contactName,
        amount: i.total,
        currency: i.currencyCode,
        day: i.issueDate,
      },
    ]),
  );
  const byCreditNote = new Map<string, Described>(
    creditNoteRows.map((c) => [
      c.id,
      {
        number: c.creditNoteNumber,
        counterparty: c.contactName,
        amount: c.total,
        currency: c.currencyCode,
        day: c.issueDate,
      },
    ]),
  );
  for (const d of documentRows) {
    const slot =
      d.kind === "invoice"
        ? byInvoice
        : d.kind === "credit_note"
          ? byCreditNote
          : byExpense;
    slot.set(d.id, describeDocument(d));
  }
  const kindById = new Map(documentRows.map((d) => [d.id, d.kind]));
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
  const sourceChange = sourceChecker(
    expenseById,
    docById,
    suppliers,
    afterLink,
  );

  return rows.map((row) =>
    withDetails(
      row,
      { byExpense, byInvoice, byCreditNote, byDoc },
      {
        kindOf: (id) => kindById.get(id),
        matchedOf: (id) => (id ? docById.get(id) : undefined),
        sourceChange,
        currentExpense: (id) => (id ? expenseById.get(id) : undefined),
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
}

function targetOf(
  row: ExceptionRow,
  doc: InboundDocument | undefined,
  loaded: {
    byExpense: Map<string, unknown>;
    byInvoice: Map<string, unknown>;
    byCreditNote: Map<string, unknown>;
  },
  kindOf: (documentId: string) => string | undefined,
): CardTarget {
  return cardTarget(row, matchedTargetOf(doc, kindOf), {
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

function withCurrentExpense(
  detail: FlagDetail | null,
  current: { total: string; taxAmount: string } | undefined,
) {
  if (!detail || current === undefined) return detail;
  if (detail.documentVat === null) {
    return { ...detail, canonicalAmount: current.total };
  }
  return {
    ...detail,
    canonicalAmount: current.total,
    canonicalVat: current.taxAmount,
    vatDiffers: !bookedVatAgrees(
      { bookedVat: detail.documentVat },
      { taxAmount: current.taxAmount },
    ),
  };
}

/**
 * A source record's amounts carry its kind's sign (a credit note shows a
 * minus); the expense side is stored signed already.
 */
function withSourceSign(
  detail: FlagDetail | null,
  recordKind: string | null | undefined,
) {
  if (!detail) return detail;
  return {
    ...detail,
    documentAmount: signedAmount(recordKind ?? null, detail.documentAmount),
    documentVat: signedAmount(recordKind ?? null, detail.documentVat),
  };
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

function withDetails(
  row: ExceptionRow,
  byId: {
    byExpense: Map<string, Described>;
    byInvoice: Map<string, Described>;
    byCreditNote: Map<string, Described>;
    byDoc: Map<string, Described>;
  },
  ctx: {
    kindOf: (documentId: string) => string | undefined;
    matchedOf: (docId: string | null) => InboundDocument | undefined;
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
  const target = targetOf(
    row,
    ctx.matchedOf(row.inboundDocumentId),
    byId,
    ctx.kindOf,
  );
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
    buttons: buttonsOf(row, {
      direction: ctx.directionOf(row.inboundDocumentId),
      target,
      canUseSource: sourceChange !== null,
    }),
    ...own,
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
