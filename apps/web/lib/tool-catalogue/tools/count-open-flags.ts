import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { expenses, inboundDocuments, invoices } from "@opentab/db/schema";
import type { ExceptionRow } from "@/lib/documents";
import type { ToolContext } from "../types";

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
 * Open flags (`open_flag` rows) whose source record is dated inside the
 * period: an expense by its expense date, an invoice or a source record by
 * its issue date. A flag counts once, however many records it points to.
 * `listExceptions` does not filter flags by period, so this does.
 */
export async function countOpenFlagsInPeriod(
  db: NonNullable<ToolContext["db"]>,
  orgId: string,
  rows: ExceptionRow[],
  period: { from: string; to: string },
): Promise<number> {
  const flags = rows.filter((r) => r.kind === "open_flag" && r.flagId);
  const idsOf = (key: "expenseId" | "invoiceId" | "inboundDocumentId") => [
    ...new Set(flags.map((f) => f[key]).filter((id): id is string => !!id)),
  ];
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
          (f.expenseId && expenseIds.has(f.expenseId)) ||
          (f.invoiceId && invoiceIds.has(f.invoiceId)) ||
          (f.inboundDocumentId && inboundIds.has(f.inboundDocumentId)),
      )
      .map((f) => f.flagId),
  ).size;
}
