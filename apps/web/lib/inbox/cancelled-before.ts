import { and, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import {
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { Money, normalizeDocumentNumber, type NewDocument } from "@/lib/books";
import { owedBy } from "./bill-fill";
import { sameNumber } from "./normalize-number";
import { billsOfSupplier } from "./same-bill";

/** Void for a reason that is no person's decision. */
const NOT_BY_A_PERSON = ["duplicate", "cancelled_in_source"];

/**
 * Whether a person cancelled a bill like this one: same supplier, number and
 * total; where either has no number, same supplier, date and total. Such a
 * bill is booked, but nothing pays it by itself.
 */
export async function cancelledBefore(
  db: Db,
  document: NewDocument,
): Promise<boolean> {
  const { content, number, issueDate } = document;
  if (document.kind !== "bill" || content?.mode !== "recorded") return false;
  const total = owedBy(content);
  const key = normalizeDocumentNumber(number ?? "");
  const voided = await billsOfSupplier(
    db,
    document.orgId,
    document,
    and(
      eq(documents.status, "void"),
      or(
        isNull(documents.voidReason),
        notInArray(documents.voidReason, NOT_BY_A_PERSON),
      ),
      // Where either has no number, the date decides below.
      key
        ? or(
            inArray(documents.numberKey, [key, ""]),
            isNull(documents.numberKey),
          )
        : undefined,
    ),
  );
  return voided.some(
    (bill) =>
      total.eq(new Money(bill.payableTotal)) &&
      (key && normalizeDocumentNumber(bill.number ?? "")
        ? sameNumber(bill.number!, number!)
        : bill.issueDate === issueDate),
  );
}

/** The card of a bill that came back after a person cancelled one like it. */
export async function noteCancelledBefore(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  await db
    .insert(documentFlags)
    .values({ orgId, documentId, kind: DOCUMENT_FLAG_KIND.LIKE_CANCELLED })
    .onConflictDoNothing();
}
