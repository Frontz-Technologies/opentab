import { and, count, eq, ne } from "drizzle-orm";
import {
  documentLines,
  documentLinks,
  documents,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { frozenCounterparty } from "./counterparty";
import { assertStoredExemptionReasons } from "./exemption";
import { assertCreditCaps } from "./credits";
import { InvalidContentError } from "./errors";
import { allocateNumber } from "./numbering";
import { assertVersion, nextUpdatedAt } from "./version";
import { assertPeriodOpen } from "./period";
import { assertHasLines, lockWithLinks, requireAction } from "./state";
import { CREDIT_KINDS, DIRECTION, type Kind } from "./kinds";

const NUMBERED_ON_ISSUE: readonly Kind[] = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
];

type Set = Partial<typeof documents.$inferInsert>;

/**
 * What a draft gains when it leaves the draft status: an issued document gets
 * its number and its frozen counterparty, a quote that is sent only the
 * counterparty (the other side holds it, so renaming the contact later changes
 * nothing). Anything else gains nothing.
 */
async function leavingDraft(
  db: Db,
  orgId: string,
  doc: Document,
  action: string,
  to: string,
  now: Date,
): Promise<Set> {
  const kind = doc.kind as Kind;
  if (doc.status !== "draft") return {};
  if (kind === "quote" && action === "send") {
    return frozenCounterparty(db, orgId, doc);
  }
  if (
    to !== "issued" ||
    doc.issuer !== "opentab" ||
    !NUMBERED_ON_ISSUE.includes(kind)
  ) {
    return {};
  }
  const set: Set = {
    issuedAt: now,
    ...(await frozenCounterparty(db, orgId, doc)),
  };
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
  return set;
}

/**
 * Refuses the void of an imported invoice that a credit note still credits:
 * the credit notes must be voided first, or the undo of the import would
 * leave a credit pointing at a void document. A link with no amount counts.
 */
async function assertNoLiveCredits(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  const rows = await db
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, documentLinks.orgId),
        eq(documents.id, documentLinks.fromDocumentId),
      ),
    )
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.toDocumentId, documentId),
        eq(documentLinks.type, "credits"),
        ne(documents.status, "void"),
      ),
    );
  if (rows.length > 0)
    throw new InvalidContentError(
      "has_credits",
      "Void the credit notes of this document first",
    );
}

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
    /** The `version` the caller read; another write since then is `changed_elsewhere`. */
    version?: string;
    now?: Date;
  },
): Promise<{ status: string; number: string | null }> {
  const { orgId, documentId, action } = input;
  const now = input.now ?? new Date();
  const { doc } = await lockWithLinks(db, orgId, documentId);
  assertVersion(doc, input.version);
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
    if (DIRECTION[kind] === "sale" && doc.issuer === "opentab") {
      await assertStoredExemptionReasons(db, orgId, documentId);
    }
    if (CREDIT_KINDS.includes(kind)) {
      await assertCreditCaps(db, orgId, doc);
    }
  }

  const set: Partial<typeof documents.$inferInsert> = {
    status: to,
    updatedAt: nextUpdatedAt(doc.updatedAt, now),
  };
  Object.assign(set, await leavingDraft(db, orgId, doc, action, to, now));
  if (action === "send") set.sentAt = doc.sentAt ?? now;
  if (to === "void") {
    set.voidedAt = now;
    set.voidReason = input.voidReason ?? null;
    if (doc.issuer === "external" && doc.origin === "import") {
      await assertNoLiveCredits(db, orgId, documentId);
      set.importIdempotencyKey = null;
    }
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
  version?: string,
): Promise<void> {
  const { doc } = await lockWithLinks(db, orgId, documentId);
  assertVersion(doc, version);
  await requireAction(db, doc, action);
  if (action === "restore" && CREDIT_KINDS.includes(doc.kind as Kind)) {
    await assertCreditCaps(db, orgId, doc);
  }
  const set: Partial<typeof documents.$inferInsert> = {
    deletedAt,
    updatedAt: nextUpdatedAt(doc.updatedAt),
  };
  if (
    action === "delete" &&
    doc.origin === "import" &&
    DIRECTION[doc.kind as Kind] === "sale"
  ) {
    set.importIdempotencyKey = null;
  }
  await db
    .update(documents)
    .set(set)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
}

/** Soft delete of a draft; the row stays and can be restored. */
export const softDeleteDocument = (
  db: Db,
  input: { orgId: string; documentId: string; version?: string },
) =>
  setDeleted(
    db,
    input.orgId,
    input.documentId,
    "delete",
    new Date(),
    input.version,
  );

export const restoreDocument = (
  db: Db,
  input: { orgId: string; documentId: string; version?: string },
) =>
  setDeleted(db, input.orgId, input.documentId, "restore", null, input.version);
