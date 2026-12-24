import { and, count, eq } from "drizzle-orm";
import { documentLines, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { frozenCounterparty } from "./counterparty";
import { assertCreditCaps } from "./credits";
import { allocateNumber } from "./numbering";
import { assertPeriodOpen } from "./period";
import { assertHasLines, lockWithLinks, requireAction } from "./state";
import { CREDIT_KINDS, type Kind } from "./kinds";

const NUMBERED_ON_ISSUE: readonly Kind[] = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
];

/**
 * Moves a document along the action map: issue, send, void, convert, accept,
 * reject. Locks the document, then the series (issue and send of a draft take
 * the next number). Changes nothing outside the caller's transaction, and sends
 * nothing: delivery is not decided here.
 */
export async function applyTransition(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    action: string;
    voidReason?: string;
    now?: Date;
  },
): Promise<{ status: string; number: string | null }> {
  const { orgId, documentId, action } = input;
  const now = input.now ?? new Date();
  const { doc } = await lockWithLinks(db, orgId, documentId);
  const to = await requireAction(db, doc, action);
  if (to === null) throw new Error(`${action} is not a status change`);
  // Issuing and voiding touch the record; resending and a quote's steps do not.
  if ((doc.status === "draft" && to === "issued") || to === "void") {
    await assertPeriodOpen(db, orgId, [doc.issueDate]);
  }
  const kind = doc.kind as Kind;
  if (to === "issued" && doc.status === "draft") {
    const [lines] = await db
      .select({ n: count() })
      .from(documentLines)
      .where(
        and(
          eq(documentLines.orgId, orgId),
          eq(documentLines.documentId, documentId),
        ),
      );
    assertHasLines(lines.n);
    if (CREDIT_KINDS.includes(kind)) {
      await assertCreditCaps(db, orgId, doc);
    }
  }

  const set: Partial<typeof documents.$inferInsert> = {
    status: to,
    updatedAt: now,
  };
  if (
    to === "issued" &&
    doc.status === "draft" &&
    doc.issuer === "opentab" &&
    NUMBERED_ON_ISSUE.includes(kind)
  ) {
    set.issuedAt = now;
    Object.assign(set, await frozenCounterparty(db, orgId, doc));
    if (!doc.number) {
      const next = await allocateNumber(
        db,
        orgId,
        kind,
        doc.seriesId,
        doc.issueDate,
      );
      set.number = next.number;
      set.seriesId = next.seriesId;
    }
  }
  if (action === "send") set.sentAt = now;
  // A quote that goes out is a document the other side holds: its counterparty stays as sent.
  if (action === "send" && kind === "quote" && doc.status === "draft") {
    Object.assign(set, await frozenCounterparty(db, orgId, doc));
  }
  if (to === "void") {
    set.voidedAt = now;
    set.voidReason = input.voidReason ?? null;
  }
  await db
    .update(documents)
    .set(set)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
  return { status: to, number: set.number ?? doc.number };
}

async function setDeleted(
  db: Db,
  orgId: string,
  documentId: string,
  action: "delete" | "restore",
  deletedAt: Date | null,
): Promise<void> {
  const { doc } = await lockWithLinks(db, orgId, documentId);
  await requireAction(db, doc, action);
  if (action === "restore" && CREDIT_KINDS.includes(doc.kind as Kind)) {
    await assertCreditCaps(db, orgId, doc);
  }
  await db
    .update(documents)
    .set({ deletedAt, updatedAt: new Date() })
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
}

/** Soft delete of a draft; the row stays and can be restored. */
export const softDeleteDocument = (
  db: Db,
  input: { orgId: string; documentId: string },
) => setDeleted(db, input.orgId, input.documentId, "delete", new Date());

export const restoreDocument = (
  db: Db,
  input: { orgId: string; documentId: string },
) => setDeleted(db, input.orgId, input.documentId, "restore", null);
