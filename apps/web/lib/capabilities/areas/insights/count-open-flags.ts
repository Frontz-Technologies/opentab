import type { Db } from "@opentab/db";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import { issueDatesOf, type Kind } from "@/lib/books";
import type { ExceptionRow } from "@/lib/documents";
import type { ExecutionContext } from "../../core/context";

/** The kinds of `document` a flag can sit on. */
const FLAGGED_KINDS: readonly Kind[] = [
  "invoice",
  "credit_note",
  "bill",
  "supplier_credit",
];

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
    FLAGGED_KINDS,
  );
  const documentIds = new Set(
    [...documentDates]
      .filter(([, d]) => d >= period.from && d <= period.to)
      .map(([id]) => id),
  );
  const [expenseIds, inboundIds] = await Promise.all([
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
          (f.inboundDocumentId && inboundIds.has(f.inboundDocumentId)),
      )
      .map((f) => f.flagId),
  ).size;
}
