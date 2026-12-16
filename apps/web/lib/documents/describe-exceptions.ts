import { and, eq, inArray } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSupportedCurrency } from "@/lib/currency";
import type { NotDraftableReason } from "./draft-source-record";
import { canBecomeExpense } from "./expense-source";
import type { ExceptionGroup } from "./group-exceptions";
import { canOverwriteFromSource } from "./source-overwrite";
import { purchaseSuppliers, purchasesNeedingPerson } from "./purchase";
import { readStateOf, type ReadState } from "./read-state";
import { SOURCE_RECORD_KIND, type ExceptionRow } from "./types";

/**
 * What the cards say about an amount mismatch, chosen from the row's own data:
 * a genuine reverse charge first (a person decides, the amounts are never set
 * from it); then the amounts, whenever the flag has an expense or an invoice of
 * the user's; a flag with neither says only what the source states, because
 * nothing was booked. Never the reverse-charge copy on an ordinary flag.
 */
export type MismatchReason =
  | "reverse_charge_vat"
  | "no_expense_reverse_charge"
  | "amounts"
  | "no_expense_vat"
  | "no_expense_amount";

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
  /** "Use myDATA values" would work: the server's own rule (`canOverwriteFromSource`). */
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

/**
 * Adds number, counterparty and amount to exception rows, for the to-do list.
 * Three batched queries, each scoped to `orgId`; a row whose document is not
 * in the org simply gets no details.
 */
export async function describeExceptions(
  orgId: string,
  rows: ExceptionRow[],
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

  return rows.map((row) =>
    withDetails(row, byExpense, byInvoice, byDoc, suppliers),
  );
}

/** What the cards say about a mismatch, from the row alone (see `MismatchReason`). */
function reasonOf(row: ExceptionRow, needsPerson: boolean): MismatchReason {
  const owned = !!(row.expenseId || row.invoiceId);
  if (needsPerson)
    return owned ? "reverse_charge_vat" : "no_expense_reverse_charge";
  if (owned) return "amounts";
  return row.flagDetail?.documentVat ? "no_expense_vat" : "no_expense_amount";
}

/** The server's own rule for "Use myDATA values", read for one flag row. */
function canUseSourceOf(
  row: ExceptionRow,
  doc: Described | undefined,
  expense: Described | undefined,
  needsPerson: boolean,
  suppliers: Map<string, unknown>,
): boolean {
  return (
    row.flagKind === "amount_mismatch" &&
    canOverwriteFromSource({
      fromTaxOffice:
        doc?.recordSource === INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED ||
        (!!row.inboundDocumentId && suppliers.has(row.inboundDocumentId)),
      amount: doc?.amount ?? null,
      currency: doc?.currency ?? null,
      needsPerson,
      expenseCurrency: expense?.currency ?? null,
    })
  );
}

/** One row with what is known about its expense, invoice or document. */
function withDetails(
  row: ExceptionRow,
  byExpense: Map<string, Described>,
  byInvoice: Map<string, Described>,
  byDoc: Map<string, Described>,
  suppliers: Map<string, unknown>,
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
  const expense = row.expenseId ? byExpense.get(row.expenseId) : undefined;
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
    reason: reasonOf(row, needsPerson),
    canUseSource: canUseSourceOf(row, doc, expense, needsPerson, suppliers),
  };
}

/**
 * Describes the rows of grouped exceptions in one pass, so only the rows that
 * are shown cost a query. Group order and totals are kept.
 */
export async function describeGroups(
  orgId: string,
  groups: ExceptionGroup<ExceptionRow>[],
): Promise<ExceptionGroup<ExceptionView>[]> {
  const described = await describeExceptions(
    orgId,
    groups.flatMap((g) => g.rows),
  );
  let start = 0;
  return groups.map((group) => {
    const rows = described.slice(start, start + group.rows.length);
    start += group.rows.length;
    return { ...group, rows };
  });
}
