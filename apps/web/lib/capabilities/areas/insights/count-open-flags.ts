import type { Db } from "@opentab/db";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { expenses, inboundDocuments, invoices } from "@opentab/db/schema";
import { issueDatesOf, type Kind } from "@/lib/books";
import { DOCUMENT_READ_KINDS, type ExceptionRow } from "@/lib/documents";
import type { ExecutionContext } from "../../core/context";

/** Record ids per query, so one statement never carries thousands of binds. */
const ID_CHUNK = 1000;

async function foundIn(
  ids: string[],
  read: (chunk: string[]) => Promise<{ id: string }[]>,
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    for (const r of await read(ids.slice(i, i + ID_CHUNK))) found.add(r.id);
  }
  return found;
}

/**
 * Open flags whose source record date is in the period; counted once each.
 * listExceptions does not filter flags by period, so this does.
 */
export async function countOpenFlagsInPeriod(
  db: Db,
  orgId: string,
  rows: ExceptionRow[],
  period: { from: string; to: string },
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<number> {
  const flags = rows.filter((r) => r.kind === "open_flag" && r.flagId);
  const idsOf = (
    key: "expenseId" | "invoiceId" | "creditNoteId" | "inboundDocumentId",
  ) => [
    ...new Set(flags.map((f) => f[key]).filter((id): id is string => !!id)),
  ];
  const documentDates = await issueDatesOf(
    db,
    orgId,
    [
      ...new Set([
        ...idsOf("expenseId"),
        ...idsOf("invoiceId"),
        ...idsOf("creditNoteId"),
      ]),
    ],
    documentKinds,
  );
  const documentIds = new Set(
    [...documentDates]
      .filter(([, d]) => d >= period.from && d <= period.to)
      .map(([id]) => id),
  );
  const [expenseIds, invoiceIds, inboundIds] = await Promise.all([
    foundIn(idsOf("expenseId"), (chunk) =>
      db
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.orgId, orgId),
            inArray(expenses.id, chunk),
            gte(expenses.expenseDate, period.from),
            lte(expenses.expenseDate, period.to),
          ),
        ),
    ),
    foundIn(idsOf("invoiceId"), (chunk) =>
      db
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            eq(invoices.orgId, orgId),
            inArray(invoices.id, chunk),
            gte(invoices.issueDate, period.from),
            lte(invoices.issueDate, period.to),
          ),
        ),
    ),
    foundIn(idsOf("inboundDocumentId"), (chunk) =>
      db
        .select({ id: inboundDocuments.id })
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            inArray(inboundDocuments.id, chunk),
            gte(inboundDocuments.issueDate, period.from),
            lte(inboundDocuments.issueDate, period.to),
          ),
        ),
    ),
  ]);
  return new Set(
    flags
      .filter(
        (f) =>
          (f.expenseId && documentIds.has(f.expenseId)) ||
          (f.invoiceId && documentIds.has(f.invoiceId)) ||
          (f.creditNoteId && documentIds.has(f.creditNoteId)) ||
          (f.expenseId && expenseIds.has(f.expenseId)) ||
          (f.invoiceId && invoiceIds.has(f.invoiceId)) ||
          (f.inboundDocumentId && inboundIds.has(f.inboundDocumentId)),
      )
      .map((f) => f.flagId),
  ).size;
}
