import { and, desc, eq, inArray, ne } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  invoices,
  EXPENSE_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { DocumentRow } from "./types";

const OPENTAB = "opentab";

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

  const expenseIds = expenseRows.map((e) => e.id);
  const invoiceIds = invoiceRows.map((i) => i.id);
  const linked = await Promise.all([
    expenseIds.length
      ? db
          .select({
            expenseId: inboundDocuments.matchedExpenseId,
            source: inboundDocuments.source,
          })
          .from(inboundDocuments)
          .where(
            and(
              eq(inboundDocuments.orgId, orgId),
              ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
              inArray(inboundDocuments.matchedExpenseId, expenseIds),
            ),
          )
      : [],
    invoiceIds.length
      ? db
          .select({
            invoiceId: inboundDocuments.matchedInvoiceId,
            source: inboundDocuments.source,
          })
          .from(inboundDocuments)
          .where(
            and(
              eq(inboundDocuments.orgId, orgId),
              ne(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
              inArray(inboundDocuments.matchedInvoiceId, invoiceIds),
            ),
          )
      : [],
  ]);
  const sourcesFor = new Map<string, Set<string>>();
  for (const l of linked[0]) {
    if (!l.expenseId) continue;
    sourcesFor.set(
      l.expenseId,
      (sourcesFor.get(l.expenseId) ?? new Set()).add(l.source),
    );
  }
  for (const l of linked[1]) {
    if (!l.invoiceId) continue;
    sourcesFor.set(
      l.invoiceId,
      (sourcesFor.get(l.invoiceId) ?? new Set()).add(l.source),
    );
  }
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
      foundIn: foundIn(e.id, e.source !== EXPENSE_SOURCE.MYDATA),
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
