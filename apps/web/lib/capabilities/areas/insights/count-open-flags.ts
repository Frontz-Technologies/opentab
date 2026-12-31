import type { Db } from "@opentab/db";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { inboxItems } from "@opentab/db/schema";
import { BOOKED_KINDS, issueDatesOf } from "@/lib/books";
import type { ExceptionRow } from "@/lib/inbox";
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
): Promise<number> {
  const flags = rows.filter((r) => r.kind === "open_flag" && r.flagId);
  const idsOf = (
    key: "expenseId" | "invoiceId" | "creditNoteId" | "inboxItemId",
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
    BOOKED_KINDS,
  );
  const documentIds = new Set(
    [...documentDates]
      .filter(([, d]) => d >= period.from && d <= period.to)
      .map(([id]) => id),
  );
  const inboxItemIds = await foundIn(idsOf("inboxItemId"), (chunk) =>
    db
      .select({ id: inboxItems.id })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          inArray(inboxItems.id, chunk),
          gte(inboxItems.issueDate, period.from),
          lte(inboxItems.issueDate, period.to),
        ),
      ),
  );
  return new Set(
    flags
      .filter(
        (f) =>
          (f.expenseId && documentIds.has(f.expenseId)) ||
          (f.invoiceId && documentIds.has(f.invoiceId)) ||
          (f.creditNoteId && documentIds.has(f.creditNoteId)) ||
          (f.inboxItemId && inboxItemIds.has(f.inboxItemId)),
      )
      .map((f) => f.flagId),
  ).size;
}
