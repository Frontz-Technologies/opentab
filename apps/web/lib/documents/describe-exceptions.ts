import { and, eq, inArray } from "drizzle-orm";
import {
  creditNotes,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  type Expense,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import { pageButtons, type CardButton, type CardFacts } from "./card-actions";
import type { Difference } from "./reconcile-types";
import type { NotDraftableReason } from "./draft-source-record";
import { canBecomeExpense } from "./expense-source";
import type { ExceptionGroup } from "./group-exceptions";
import { bookedVatAgrees } from "./booked-vat";
import type { AfterLink } from "./missing-vat";
import { prepareSourceOverwrite, type SourceChange } from "./source-overwrite";
import { isTransmittedPurchase } from "./purchase";
import { readStateOf, type ReadState } from "./read-state";
import { signedAmount } from "./signed-amount";
import {
  SOURCE_RECORD_KIND,
  type ExceptionRow,
  type FlagDetail,
  type SourceReviewReason,
} from "./types";

/**
 * What the cards say about an amount mismatch, chosen from the row's own data:
 * the reason stored on a record that needs a person first (the amounts are
 * never set from it); then the amounts, whenever the flag has an expense or an invoice of
 * the user's; a flag with neither says only what the source states, because
 * nothing was booked. An issued record (a sale or an issued credit note) never
 * gets expense copy: with no owner it says nothing about amounts. A review
 * reason only ever comes from the row.
 */
export type MismatchReason =
  | SourceReviewReason
  | "amounts"
  | "no_expense_vat"
  | "no_expense_amount"
  | "no_amount"
  | "cancelled";

export type CardTarget = {
  expenseId: string | null;
  invoiceId: string | null;
  creditNoteId: string | null;
};

/** An exception row with what the page shows about the document behind it. */
export type ExceptionView = ExceptionRow & {
  number: string | null;
  counterparty: string | null;
  amount: string | null;
  currency: string | null;
  /** The source document's currency behind a flag, when there is one. */
  documentCurrency: string | null;
  /** Stored file name of a source record. */
  fileName: string | null;
  /** For a source record: `credit_note`, `invoice` or `receipt`. */
  recordKind: string | null;
  /** Source rows only: why "Create expense" is not offered, if it is not. */
  draftBlockedBy: NotDraftableReason | null;
  /** Source rows only: how far reading an unread mail file got, if it is unread. */
  readState: ReadState | null;
  /** Where the source record came from, for a record or a flag on one. */
  recordSource: string | null;
  /** Why a person must decide this record (stored on it): amounts are never set from it. */
  reviewReason: SourceReviewReason | null;
  /**
   * What the record is linked to: the flag's own targets, else what its
   * source row is matched to now. Title link and cancelled text read it.
   */
  target: CardTarget;
  /** What the cards say about a mismatch row: the real reason, chosen from the row. */
  reason: MismatchReason;
  /** The buttons this card shows, from the one table in `card-actions.ts`; none when the table refuses the card. */
  buttons: CardButton[];
  /** `suggested_match`: the older expense the draft may be, as labels; null when it is not in the org. */
  related: RelatedLabel | null;
  /** `several`: the documents that fit, labelled for the card; ones not in the org are left out. */
  candidates: CandidateLabel[];
  /** Documents that fit but were not kept on the flag (it stores a few); they are only counted. */
  candidatesCut: number;
  /**
   * What "Use myDATA values" would change, as the record's amounts will be
   * written; null when the button is not offered (see `prepareSourceOverwrite`).
   */
  sourceChange: SourceChange | null;
};

/** The older expense a `suggested_match` card names: labels only, no ids. */
export type RelatedLabel = Pick<
  CandidateLabel,
  "number" | "day" | "amount" | "currency"
>;

/** One document a `several` card lists: labels only, no ids. */
export type CandidateLabel = {
  number: string | null;
  /** ISO day. */
  day: string | null;
  amount: string | null;
  currency: string | null;
  differences: Difference[];
};

type Described = Partial<Omit<ExceptionView, keyof ExceptionRow>> & {
  /** ISO issue day of an expense, invoice or credit note. */
  day?: string | null;
};

const unique = (ids: (string | null)[]) => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

type ParkReason = typeof import("@/lib/country").creditParkReason;

/** Why a stored record can never be drafted, judged from the row alone. */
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
 * The card's test for "Use myDATA values", over rows already loaded. A record
 * whose lines cannot be prepared (the country throws) gets no button; the
 * other rows of the list still render.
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

/** The rows the cards point at, one query per table, each scoped to `orgId`. */
async function loadByIds(orgId: string, rows: ExceptionRow[]) {
  const ids = (pick: (r: ExceptionRow) => string | null) =>
    unique(rows.map(pick));
  /** The documents a `several` card lists. */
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
  // A source row's own links are loaded too, so a card shows them only when
  // they are documents of this organisation.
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
  return [expenseRows, invoiceRows, creditNoteRows, docRows] as const;
}

/**
 * Adds number, counterparty and amount to exception rows, for the to-do list.
 * Batched queries (one per table), each scoped to `orgId`; a row whose document is not
 * in the org simply gets no details.
 */
export async function describeExceptions(
  orgId: string,
  rows: ExceptionRow[],
  /** The country's fill, so the card knows the VAT a fill would book. */
  afterLink?: AfterLink,
): Promise<ExceptionView[]> {
  const [expenseRows, invoiceRows, creditNoteRows, docRows] = await loadByIds(
    orgId,
    rows,
  );

  const byExpense = new Map<string, Described>(
    expenseRows.map((e) => [
      e.id,
      {
        number: e.supplierInvoiceNumber ?? e.expenseNumber,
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

  // The overwrite is judged on what it would leave, from rows already loaded.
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
        matchedOf: (id) => (id ? docById.get(id) : undefined),
        sourceChange,
        currentExpense: (id) => (id ? expenseById.get(id) : undefined),
        directionOf: (id) =>
          id && docById.get(id)?.direction === "sale" ? "sale" : "purchase",
        // Issued by the user, not received: no purchase supplier, no expense source.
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

/**
 * The flag's own targets, or with none what its source row is matched to now,
 * each kept only when the document was loaded for this organisation.
 */
function targetOf(
  row: ExceptionRow,
  doc: InboundDocument | undefined,
  loaded: {
    byExpense: Map<string, unknown>;
    byInvoice: Map<string, unknown>;
    byCreditNote: Map<string, unknown>;
  },
): CardTarget {
  const own = {
    expenseId: loaded.byExpense.has(row.expenseId ?? "") ? row.expenseId : null,
    invoiceId: loaded.byInvoice.has(row.invoiceId ?? "") ? row.invoiceId : null,
    creditNoteId: loaded.byCreditNote.has(row.creditNoteId ?? "")
      ? row.creditNoteId
      : null,
  };
  if (own.expenseId || own.invoiceId || own.creditNoteId) return own;
  if (row.expenseId || row.invoiceId || row.creditNoteId) return own;
  const kept = (id: string | null | undefined, ids: Map<string, unknown>) =>
    id && ids.has(id) ? id : null;
  return {
    expenseId: kept(doc?.matchedExpenseId, loaded.byExpense),
    invoiceId: kept(doc?.matchedInvoiceId, loaded.byInvoice),
    creditNoteId: kept(doc?.matchedCreditNoteId, loaded.byCreditNote),
  };
}

/** What the cards say about a mismatch, from the row alone (see `MismatchReason`). */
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

/** The card compares with the expense as it is now: an edit after the flag shows. */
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
 * A source record's own amounts carry its kind's sign (a credit note shows a
 * minus). The expense side is stored signed already, so it is left alone.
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

/** The documents a `several` card lists; one not found in the org is left out. */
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

/** The older expense of a `suggested_match` card, when it is one of this organisation's. */
function relatedLabel(
  row: ExceptionRow,
  byExpense: Map<string, Described>,
): RelatedLabel | null {
  const found = row.relatedExpenseId
    ? byExpense.get(row.relatedExpenseId)
    : undefined;
  return found
    ? {
        number: found.number ?? null,
        day: found.day ?? null,
        amount: found.amount ?? null,
        currency: found.currency ?? null,
      }
    : null;
}

/** Documents that fit a `several` card but were not kept on its flag. */
function candidatesCutOf(row: ExceptionRow): number {
  const detail = row.flagDetail;
  return Math.max(
    0,
    (detail?.candidateCount ?? 0) - (detail?.candidates?.length ?? 0),
  );
}

/** One row with what is known about its expense, invoice or document. */
function withDetails(
  row: ExceptionRow,
  byId: {
    byExpense: Map<string, Described>;
    byInvoice: Map<string, Described>;
    byCreditNote: Map<string, Described>;
    byDoc: Map<string, Described>;
  },
  ctx: {
    matchedOf: (docId: string | null) => InboundDocument | undefined;
    sourceChange: (row: ExceptionRow) => SourceChange | null;
    isIssued: (docId: string | null) => boolean;
    directionOf: (docId: string | null) => "purchase" | "sale";
    /** The expense's total and VAT as they are now, not as they were when the flag was raised. */
    currentExpense: (
      expenseId: string | null,
    ) => { total: string; taxAmount: string } | undefined;
  },
): ExceptionView {
  const { byExpense, byInvoice, byCreditNote, byDoc } = byId;
  // A flag on an unread file needs the file's read state too.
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
  const related = relatedLabel(row, byExpense);
  return {
    ...row,
    // The older expense's id goes no further than the card when it is not this organisation's.
    relatedExpenseId: related ? row.relatedExpenseId : null,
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
      hasExpense: target.expenseId !== null,
      canUseSource: sourceChange !== null,
    }),
    ...own,
    flagDetail: withSourceSign(
      withCurrentExpense(row.flagDetail, ctx.currentExpense(row.expenseId)),
      doc?.recordKind,
    ),
    related,
    candidates: labelCandidates(row, byId),
    candidatesCut: candidatesCutOf(row),
    reason: reasonOf(row, reviewReason, ctx.isIssued(row.inboundDocumentId)),
    sourceChange,
  };
}

/** The buttons of an open flag, judged on the checked target, never the raw flag ids. */
function buttonsOf(
  row: ExceptionRow,
  facts: Pick<CardFacts, "direction" | "hasExpense" | "canUseSource">,
): CardButton[] {
  if (row.kind !== "open_flag") return [];
  return pageButtons({
    flagKind: row.flagKind,
    reason: row.flagDetail?.reason ?? null,
    ...facts,
  });
}

/**
 * Describes the rows of grouped exceptions in one pass, so only the rows that
 * are shown cost a query. Group order and totals are kept.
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
