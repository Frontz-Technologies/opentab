import { and, eq, inArray } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  type Expense,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import type { NotDraftableReason } from "./draft-source-record";
import { canBecomeExpense } from "./expense-source";
import type { ExceptionGroup } from "./group-exceptions";
import { bookedVatAgrees } from "./booked-vat";
import { expensesTakingFill, type AfterLink } from "./missing-vat";
import { prepareSourceOverwrite } from "./source-overwrite";
import { purchaseSuppliers, purchasesNeedingPerson } from "./purchase";
import { readStateOf, type ReadState } from "./read-state";
import {
  SOURCE_RECORD_KIND,
  type ExceptionRow,
  type FlagDetail,
} from "./types";

/**
 * What the cards say about an amount mismatch, chosen from the row's own data:
 * a genuine reverse charge first (a person decides, the amounts are never set
 * from it); then the amounts, whenever the flag has an expense or an invoice of
 * the user's; a flag with neither says only what the source states, because
 * nothing was booked. An issued record (a sale or an issued credit note) never
 * gets expense copy: with no owner it says nothing about amounts. Never the
 * reverse-charge copy on an ordinary flag.
 */
export type MismatchReason =
  | "reverse_charge_vat"
  | "no_expense_reverse_charge"
  | "amounts"
  | "no_expense_vat"
  | "no_expense_amount"
  | "no_amount";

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
  /** The record is a purchase whose VAT a person must decide: amounts are never set from it. */
  needsPerson: boolean;
  /** What the cards say about a mismatch row: the real reason, chosen from the row. */
  reason: MismatchReason;
  /** "Use myDATA values" would work: the proposal of `prepareSourceOverwrite` exists and books the record's VAT. */
  canUseSource: boolean;
};

type Described = Partial<Omit<ExceptionView, keyof ExceptionRow>>;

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

/** The expenses of amount mismatch rows that may take the country's fill. */
async function fillingExpenses(
  orgId: string,
  rows: ExceptionRow[],
  afterLink?: AfterLink,
) {
  if (!afterLink?.prepare) return new Set<string>();
  const ids = rows
    .filter((r) => r.flagKind === "amount_mismatch")
    .map((r) => r.expenseId);
  return expensesTakingFill(db, orgId, unique(ids));
}

/** The card's test for "Use myDATA values", over rows already loaded. */
function sourceChecker(
  expenseById: Map<string, Expense>,
  docById: Map<string, InboundDocument>,
  suppliers: Map<string, unknown>,
  filling: Set<string>,
  afterLink?: AfterLink,
) {
  return (row: ExceptionRow, needsPerson: boolean) => {
    const doc = row.inboundDocumentId
      ? docById.get(row.inboundDocumentId)
      : undefined;
    if (row.flagKind !== "amount_mismatch" || !doc) return false;
    const expense = row.expenseId ? expenseById.get(row.expenseId) : undefined;
    return !!prepareSourceOverwrite({
      doc,
      isPurchase: suppliers.has(doc.id),
      needsPerson,
      expense: expense ?? null,
      fill:
        expense && filling.has(expense.id)
          ? (afterLink?.prepare?.(doc) ?? null)
          : null,
    });
  };
}

/**
 * Adds number, counterparty and amount to exception rows, for the to-do list.
 * Batched queries (one per table, plus two for the fill check), each scoped to `orgId`; a row whose document is not
 * in the org simply gets no details.
 */
export async function describeExceptions(
  orgId: string,
  rows: ExceptionRow[],
  /** The country's fill, so the card knows the VAT a fill would book. */
  afterLink?: AfterLink,
): Promise<ExceptionView[]> {
  const expenseIds = unique(rows.map((r) => r.expenseId));
  const invoiceIds = unique(rows.map((r) => r.invoiceId));
  const docIds = unique(rows.map((r) => r.inboundDocumentId));

  const [expenseRows, invoiceRows, docRows] = await Promise.all([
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
    docIds.length
      ? db
          .select()
          .from(inboundDocuments)
          .where(
            and(
              eq(inboundDocuments.orgId, orgId),
              inArray(inboundDocuments.id, docIds),
            ),
          )
      : [],
  ]);

  const byExpense = new Map<string, Described>(
    expenseRows.map((e) => [
      e.id,
      {
        number: e.supplierInvoiceNumber ?? e.expenseNumber,
        counterparty: e.contactName,
        amount: e.total,
        currency: e.currencyCode,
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
      },
    ]),
  );
  // Loaded on demand: lib/country imports this module back.
  const parkReason: ParkReason = docRows.some(
    (d) => d.kind === SOURCE_RECORD_KIND.CREDIT_NOTE,
  )
    ? (await import("@/lib/country")).creditParkReason
    : () => null;
  const suppliers = await purchaseSuppliers(docRows);
  const needing = await purchasesNeedingPerson(docRows);
  const byDoc = new Map<string, Described>(
    docRows.map((d) => [
      d.id,
      {
        number: d.documentNumber,
        // A purchase names its issuer; the stored counterparty may be the business.
        counterparty: suppliers.has(d.id)
          ? (suppliers.get(d.id)?.name ?? null)
          : d.counterpartyName,
        amount: d.amount,
        currency: d.currency,
        fileName: d.fileName,
        recordKind: d.kind,
        draftBlockedBy: needing.has(d.id)
          ? "reverse_charge_vat"
          : blockedBy(
              d,
              readStateOf(d, new Date()),
              parkReason,
              suppliers.has(d.id),
            ),
        needsPerson: needing.has(d.id),
        readState: readStateOf(d, new Date()),
        recordSource: d.source,
      },
    ]),
  );

  // The overwrite is judged on what it would leave, from rows already loaded;
  // only the fill check reads more, once for all rows.
  const expenseById = new Map(expenseRows.map((e) => [e.id, e]));
  const docById = new Map(docRows.map((d) => [d.id, d]));
  const filling = await fillingExpenses(orgId, rows, afterLink);
  const canUseSource = sourceChecker(
    expenseById,
    docById,
    suppliers,
    filling,
    afterLink,
  );

  return rows.map((row) =>
    withDetails(row, byExpense, byInvoice, byDoc, {
      canUseSource,
      currentExpense: (id) => (id ? expenseById.get(id) : undefined),
      // Issued by the user, not received: no purchase supplier, no expense source.
      isIssued: (id) => {
        const doc = id ? docById.get(id) : undefined;
        return !!doc && !canBecomeExpense(doc.source) && !suppliers.has(doc.id);
      },
    }),
  );
}

/** What the cards say about a mismatch, from the row alone (see `MismatchReason`). */
function reasonOf(
  row: ExceptionRow,
  needsPerson: boolean,
  issued: boolean,
): MismatchReason {
  const owned = !!(row.expenseId || row.invoiceId);
  if (issued && !owned) return "no_amount";
  if (needsPerson)
    return owned ? "reverse_charge_vat" : "no_expense_reverse_charge";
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

/** One row with what is known about its expense, invoice or document. */
function withDetails(
  row: ExceptionRow,
  byExpense: Map<string, Described>,
  byInvoice: Map<string, Described>,
  byDoc: Map<string, Described>,
  ctx: {
    canUseSource: (row: ExceptionRow, needsPerson: boolean) => boolean;
    isIssued: (docId: string | null) => boolean;
    /** The expense's total and VAT as they are now, not as they were when the flag was raised. */
    currentExpense: (
      expenseId: string | null,
    ) => { total: string; taxAmount: string } | undefined;
  },
): ExceptionView {
  // A flag on an unread file needs the file's read state too.
  const doc = row.inboundDocumentId
    ? byDoc.get(row.inboundDocumentId)
    : undefined;
  const own =
    (row.expenseId && byExpense.get(row.expenseId)) ||
    (row.invoiceId && byInvoice.get(row.invoiceId)) ||
    (row.inboundDocumentId && byDoc.get(row.inboundDocumentId)) ||
    {};
  const needsPerson = own.needsPerson ?? doc?.needsPerson ?? false;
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
    needsPerson,
    ...own,
    flagDetail: withCurrentExpense(
      row.flagDetail,
      ctx.currentExpense(row.expenseId),
    ),
    reason: reasonOf(row, needsPerson, ctx.isIssued(row.inboundDocumentId)),
    canUseSource: ctx.canUseSource(row, needsPerson),
  };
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
