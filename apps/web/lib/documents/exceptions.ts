import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import type { AnyColumn, SQL } from "drizzle-orm";
import {
  contacts,
  documentFlags,
  expenseAttachments,
  expenseItems,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
  organisations,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSourceRecordExpense } from "./expense-source";
import { sourceDateSql } from "./source-date";
import type { ExceptionKind, ExceptionRow, FlagDetail } from "./types";
import { allItemsZeroRate, isDomesticSupplier } from "./vat-rule";

export type ExceptionPeriod = { from?: string; to?: string };

function row(
  kind: ExceptionKind,
  fields: Partial<Omit<ExceptionRow, "kind">>,
): ExceptionRow {
  return {
    kind,
    expenseId: null,
    invoiceId: null,
    inboundDocumentId: null,
    flagId: null,
    flagKind: null,
    flagDetail: null,
    date: null,
    ...fields,
  };
}

function flagDetail(detail: unknown): FlagDetail | null {
  if (!detail || typeof detail !== "object") return null;
  const { documentAmount, canonicalAmount } = detail as Record<string, unknown>;
  const amount = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    documentAmount: amount(documentAmount),
    canonicalAmount: amount(canonicalAmount),
  };
}

/** A fixed order for a to-do group: newest first, then id for ties. */
const newestFirst = (date: AnyColumn | SQL, id: AnyColumn) => [
  sql`${date} desc nulls last`,
  asc(id),
];

function expenseRange(orgId: string, period?: ExceptionPeriod): SQL {
  const conditions = [eq(expenses.orgId, orgId)];
  if (period?.from) conditions.push(gte(expenses.expenseDate, period.from));
  if (period?.to) conditions.push(lte(expenses.expenseDate, period.to));
  return and(...conditions) as SQL;
}

async function expenseExceptions(
  orgId: string,
  period?: ExceptionPeriod,
): Promise<ExceptionRow[]> {
  const rows: ExceptionRow[] = [];
  const hasAttachment = db
    .select({ one: sql`1` })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, expenses.id));

  const missingReceipt = await db
    .select({
      id: expenses.id,
      date: expenses.expenseDate,
      source: expenses.source,
    })
    .from(expenses)
    .where(and(expenseRange(orgId, period), notExists(hasAttachment)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  for (const e of missingReceipt) {
    rows.push(
      row(
        isSourceRecordExpense(e.source)
          ? "received_missing_pdf"
          : "expense_missing_receipt",
        { expenseId: e.id, date: e.date },
      ),
    );
  }

  const missingCategory = await db
    .select({ id: expenses.id, date: expenses.expenseDate })
    .from(expenses)
    .where(and(expenseRange(orgId, period), isNull(expenses.categoryId)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  for (const e of missingCategory) {
    rows.push(
      row("expense_missing_category", { expenseId: e.id, date: e.date }),
    );
  }

  return rows;
}

async function missingVatExceptions(
  orgId: string,
  period?: ExceptionPeriod,
): Promise<ExceptionRow[]> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const confirmed = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenses.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  const candidates = await db
    .select({
      id: expenses.id,
      date: expenses.expenseDate,
      contactCountry: contacts.countryCode,
    })
    .from(expenses)
    .leftJoin(
      contacts,
      and(eq(contacts.id, expenses.contactId), eq(contacts.orgId, orgId)),
    )
    .where(and(expenseRange(orgId, period), notExists(confirmed)))
    .orderBy(...newestFirst(expenses.expenseDate, expenses.id));
  if (candidates.length === 0) return [];

  const items = await db
    .select({
      expenseId: expenseItems.expenseId,
      taxRate: expenseItems.taxRate,
    })
    .from(expenseItems)
    .where(
      inArray(
        expenseItems.expenseId,
        candidates.map((c) => c.id),
      ),
    );
  const rates = new Map<string, string[]>();
  for (const item of items) {
    rates.set(item.expenseId, [
      ...(rates.get(item.expenseId) ?? []),
      item.taxRate,
    ]);
  }

  return candidates
    .filter(
      (c) =>
        isDomesticSupplier(c.contactCountry, org?.countryCode ?? null) &&
        allItemsZeroRate(rates.get(c.id) ?? []),
    )
    .map((c) => row("expense_missing_vat", { expenseId: c.id, date: c.date }));
}

async function invoiceExceptions(
  orgId: string,
  period?: ExceptionPeriod,
): Promise<ExceptionRow[]> {
  const conditions = [
    eq(invoices.orgId, orgId),
    eq(invoices.origin, "external"),
  ];
  if (period?.from) conditions.push(gte(invoices.issueDate, period.from));
  if (period?.to) conditions.push(lte(invoices.issueDate, period.to));
  const hasAttachment = db
    .select({ one: sql`1` })
    .from(invoiceAttachments)
    .where(eq(invoiceAttachments.invoiceId, invoices.id));
  const missing = await db
    .select({ id: invoices.id, date: invoices.issueDate })
    .from(invoices)
    .where(and(...conditions, notExists(hasAttachment)))
    .orderBy(...newestFirst(invoices.issueDate, invoices.id));
  return missing.map((i) =>
    row("issued_missing_pdf", { invoiceId: i.id, date: i.date }),
  );
}

async function sourceExceptions(
  orgId: string,
  period?: ExceptionPeriod,
): Promise<ExceptionRow[]> {
  const openFlag = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocuments.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const conditions = [
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
  ];
  if (period?.from) conditions.push(gte(sourceDateSql, period.from));
  if (period?.to) conditions.push(lte(sourceDateSql, period.to));
  const unprocessed = await db
    .select({ id: inboundDocuments.id, date: sourceDateSql })
    .from(inboundDocuments)
    .where(and(...conditions, notExists(openFlag)))
    .orderBy(...newestFirst(sourceDateSql, inboundDocuments.id));

  const flags = await db
    .select({
      id: documentFlags.id,
      expenseId: documentFlags.expenseId,
      invoiceId: documentFlags.invoiceId,
      inboundDocumentId: documentFlags.inboundDocumentId,
      kind: documentFlags.kind,
      detail: documentFlags.detailJson,
    })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ne(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    )
    .orderBy(...newestFirst(documentFlags.createdAt, documentFlags.id));

  return [
    ...unprocessed.map((d) =>
      row("unprocessed_source_record", {
        inboundDocumentId: d.id,
        date: d.date,
      }),
    ),
    ...flags.map((f) =>
      row("open_flag", {
        flagId: f.id,
        expenseId: f.expenseId,
        invoiceId: f.invoiceId,
        inboundDocumentId: f.inboundDocumentId,
        flagKind: f.kind,
        flagDetail: flagDetail(f.detail),
      }),
    ),
  ];
}

/**
 * Lists everything in the org that needs attention. `period` filters rows by
 * expense date or issue date; open flags are not period-filtered. Rows
 * disappear as soon as the underlying field is fixed. Foreign suppliers with
 * zero VAT are never listed as `expense_missing_vat`.
 */
export async function listExceptions(
  orgId: string,
  options: { period?: ExceptionPeriod } = {},
): Promise<ExceptionRow[]> {
  const { period } = options;
  const [expenseRows, vatRows, invoiceRows, sourceRows] = await Promise.all([
    expenseExceptions(orgId, period),
    missingVatExceptions(orgId, period),
    invoiceExceptions(orgId, period),
    sourceExceptions(orgId, period),
  ]);
  return [...expenseRows, ...vatRows, ...invoiceRows, ...sourceRows];
}

/** Booked expenses that still need a fix, as expense ids per kind of fix. */
export interface ExpenseIssues {
  receipt: string[];
  category: string[];
  vat: string[];
}

/**
 * Expense ids with a missing receipt, category or VAT. A source-record
 * expense with no file counts as a missing receipt. An expense can appear in
 * more than one list. Uses the same checks as `listExceptions`, so a fix that
 * clears a to-do row clears it here.
 */
export async function listExpenseIssues(orgId: string): Promise<ExpenseIssues> {
  const [expenseRows, vatRows] = await Promise.all([
    expenseExceptions(orgId),
    missingVatExceptions(orgId),
  ]);
  const issues: ExpenseIssues = { receipt: [], category: [], vat: [] };
  for (const r of [...expenseRows, ...vatRows]) {
    if (!r.expenseId) continue;
    if (r.kind === "expense_missing_category")
      issues.category.push(r.expenseId);
    else if (r.kind === "expense_missing_vat") issues.vat.push(r.expenseId);
    else issues.receipt.push(r.expenseId);
  }
  return issues;
}
