import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isSourceRecordExpense } from "./expense-source";
import type { DocumentRow } from "./types";

const OPENTAB = "opentab";

/** Maps an expense or invoice id to the sources of its non-ignored links. */
async function linkedSources(
  orgId: string,
  expenseIds: string[],
  invoiceIds: string[],
): Promise<Map<string, Set<string>>> {
  const links = [
    ...(expenseIds.length
      ? [inArray(inboundDocuments.matchedExpenseId, expenseIds)]
      : []),
    ...(invoiceIds.length
      ? [inArray(inboundDocuments.matchedInvoiceId, invoiceIds)]
      : []),
  ];
  const sourcesFor = new Map<string, Set<string>>();
  if (links.length === 0) return sourcesFor;

  const rows = await db
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
      source: inboundDocuments.source,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        or(...links),
      ),
    );
  for (const row of rows) {
    const id = row.expenseId ?? row.invoiceId;
    if (!id) continue;
    sourcesFor.set(id, (sourcesFor.get(id) ?? new Set()).add(row.source));
  }
  return sourcesFor;
}

/**
 * One deduplicated, newest-first page of the org's documents. An expense or
 * invoice appears once, with `foundIn` listing where it exists: "opentab"
 * (unless it was created from a source record) plus each linked source that
 * has not been ignored. Source rows with no link appear on their own.
 */
export async function listDocuments(
  orgId: string,
  options: { limit?: number; offset?: number } = {},
): Promise<DocumentRow[]> {
  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  const take = limit + offset;

  const [expenseRows, invoiceRows, orphanRows] = await Promise.all([
    db
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId))
      .orderBy(desc(expenses.expenseDate))
      .limit(take),
    db
      .select()
      .from(invoices)
      .where(eq(invoices.orgId, orgId))
      .orderBy(desc(invoices.issueDate))
      .limit(take),
    db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        ),
      )
      .orderBy(desc(inboundDocuments.issueDate))
      .limit(take),
  ]);

  const sourcesFor = await linkedSources(
    orgId,
    expenseRows.map((e) => e.id),
    invoiceRows.map((i) => i.id),
  );
  const foundIn = (id: string, fromApp: boolean) => [
    ...(fromApp ? [OPENTAB] : []),
    ...(sourcesFor.get(id) ?? []),
  ];

  const rows: DocumentRow[] = [
    ...expenseRows.map((e) => ({
      type: "expense" as const,
      id: e.id,
      date: e.expenseDate,
      number: e.supplierInvoiceNumber ?? e.expenseNumber,
      counterparty: e.contactName,
      amount: e.total,
      currency: e.currencyCode,
      foundIn: foundIn(e.id, !isSourceRecordExpense(e.source)),
    })),
    ...invoiceRows.map((i) => ({
      type: "invoice" as const,
      id: i.id,
      date: i.issueDate,
      number: i.invoiceNumber,
      counterparty: i.contactName,
      amount: i.total,
      currency: i.currencyCode,
      foundIn: foundIn(i.id, i.origin !== "external"),
    })),
    ...orphanRows.map((d) => ({
      type: "source" as const,
      id: d.id,
      date: d.issueDate ?? "",
      number: d.documentNumber,
      counterparty: d.counterpartyName,
      amount: d.amount ?? "0.00",
      currency: d.currency,
      foundIn: [d.source],
    })),
  ];

  return rows
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(offset, offset + limit);
}
